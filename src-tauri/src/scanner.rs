use encoding_rs::{WINDOWS_1251, WINDOWS_1252, WINDOWS_1253, WINDOWS_1254, WINDOWS_1255, WINDOWS_1256};
use log::info;
use lofty::prelude::*;
use regex::Regex;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use walkdir::WalkDir;

use crate::db::Database;

// Decoded by the bundled libmpv/ffmpeg. lofty reads tags for most; formats it
// can't (dsf/dff/tta/mka/caf) fall back to filename parsing in `read_tags`, the
// same graceful path video files use — so listing them never breaks scanning.
pub const AUDIO_EXTENSIONS: &[&str] = &[
    // Common
    "mp3", "flac", "aac", "m4a", "wav", "opus", "alac", "wma",
    // Ogg family
    "ogg", "oga", "spx",
    // AIFF family
    "aiff", "aif", "aifc",
    // Lossless
    "ape", "wv", "tta", "dsf", "dff",
    // Other containers
    "mpc", "mka", "caf",
];

pub const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "mov", "webm", "mkv", "avi", "wmv",
];

pub fn is_media_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            let lower = e.to_lowercase();
            AUDIO_EXTENSIONS.contains(&lower.as_str()) || VIDEO_EXTENSIONS.contains(&lower.as_str())
        })
        .unwrap_or(false)
}

fn is_video_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| VIDEO_EXTENSIONS.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

struct ParsedTags {
    title: String,
    artist: Option<String>,
    /// ALBUMARTIST (TPE2/aART) — the artist the album files under. None falls
    /// back to the track artist at ingest, so single-artist libraries are
    /// unaffected and only tagged compilations group under one album.
    album_artist: Option<String>,
    album: Option<String>,
    /// Every genre the file carries, already split ([`split_genres`]).
    genres: Vec<String>,
    year: Option<i32>,
    track_number: Option<i32>,
    duration_secs: Option<f64>,
    /// JSON object of tag keys with no dedicated column (ReplayGain among them).
    /// None for filename-derived tracks (no embedded tag to read).
    extra_tags: Option<String>,
}

/// Whether a Latin-1-range string plausibly came from a non-Latin codepage.
///
/// Text written in Greek, Cyrillic, Hebrew etc. and mis-read as Latin-1 has
/// *every* letter above U+007F, because those alphabets live entirely in the
/// high half of their codepage — garbled samples score 1.00. A genuine Western
/// name carries only a few accents among ASCII letters: "Björk" scores 0.20,
/// "Crème Brûlée" 0.27, "Grüße" 0.40. A 0.5 cutoff separates the two with room
/// to spare.
///
/// The extra `high >= 2` condition keeps a lone accented letter ("Ó") from
/// tripping the ratio on a very short field.
fn looks_like_codepage_text(s: &str) -> bool {
    let letters = s.chars().filter(|c| c.is_alphabetic()).count();
    if letters == 0 {
        return false;
    }
    let high = s
        .chars()
        .filter(|c| c.is_alphabetic() && (*c as u32) > 0x7F)
        .count();
    high >= 2 && (high * 2) >= letters
}

/// Fix misencoded tag strings from ID3v1 or Latin-1-declared ID3v2 frames.
///
/// Lofty reads non-Unicode tag strings as Latin-1 (ISO 8859-1). If the actual
/// encoding was a different codepage (e.g. Windows-1253 for Greek, Windows-1251
/// for Cyrillic), the resulting string will contain garbled Latin characters.
///
/// This function detects that case by checking if all characters are ≤ U+00FF
/// with high-byte characters present, then tries UTF-8 and common Windows
/// codepages. It picks the decoding that produces the most Unicode letters.
///
/// Codepage re-decoding is gated on [`looks_like_codepage_text`]: without that
/// guard a correctly-encoded Latin-1 name ("Björk") would be "repaired" into
/// Greek ("Bjφrk"), because the garbled reading scores 0 and *any* codepage
/// reinterpretation scores at least 1.
pub(crate) fn fix_encoding(s: &str) -> String {
    // If the string is pure ASCII, or already contains characters > U+00FF
    // (i.e. real Unicode from a properly encoded tag), return as-is.
    let has_high = s.chars().any(|c| c as u32 > 0x7F);
    if !has_high {
        return s.to_string();
    }
    let all_latin1 = s.chars().all(|c| (c as u32) <= 0x00FF);
    if !all_latin1 {
        return s.to_string();
    }

    // Extract the raw bytes (Latin-1: each char maps 1:1 to a byte)
    let bytes: Vec<u8> = s.chars().map(|c| c as u8).collect();

    // Try UTF-8 first — many modern taggers write UTF-8 into legacy fields
    if let Ok(decoded) = std::str::from_utf8(&bytes) {
        if decoded.chars().any(|c| c as u32 > 0x7F) {
            return decoded.to_string();
        }
    }

    // Only re-decode when the text actually looks like mis-decoded non-Latin
    // script. A real Latin-1 name has a few accents among ASCII letters and
    // must be left alone.
    if !looks_like_codepage_text(s) {
        return s.to_string();
    }

    redecode_codepage(s, &bytes)
}

/// [`fix_encoding`] for an internet-radio stream title (ICY `StreamTitle`).
///
/// Many stations send the title in their local codepage (Windows-1253 for a
/// Greek station) and mpv reads it as Latin-1. A stream title mixes scripts
/// far more than a tag does — "PANX ROMANA - Αθηνα" is half ASCII — so the
/// whole-string ratio of [`looks_like_codepage_text`] misses it. Here any one
/// *word* that looks mis-decoded is enough; the whole title is then
/// re-decoded with one codepage (ASCII is the same in all of them). A Western
/// title still passes untouched: "Björk - Jóga" has no word that is mostly
/// accented letters.
///
/// HTML character references are decoded last ([`decode_char_refs`]): Icecast
/// sends titles as Latin-1 unless told otherwise and writes every letter that
/// doesn't fit as `&#920;`, so a Greek title arrives as nothing but codes.
pub(crate) fn fix_stream_title_encoding(s: &str) -> String {
    decode_char_refs(&fix_stream_title_codepage(s))
}

/// Decode `&#920;`, `&#x398;` and the basic named references (`&amp;` …), once:
/// `&amp;#920;` becomes the text `&#920;`. Anything else with an `&` in it
/// ("Simon & Garfunkel", an unknown name, a control character) stays as it is.
fn decode_char_refs(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let decoded = rest
            .find(';')
            .and_then(|end| char_ref(&rest[1..end]).map(|c| (c, end + 1)));
        match decoded {
            Some((c, len)) => {
                out.push(c);
                rest = &rest[len..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The character a reference names, given what stands between `&` and `;`.
fn char_ref(name: &str) -> Option<char> {
    if let Some(num) = name.strip_prefix('#') {
        let (digits, radix) = match num.strip_prefix(['x', 'X']) {
            Some(hex) => (hex, 16),
            None => (num, 10),
        };
        // `from_str_radix` accepts a leading '+', which is not a reference.
        if !digits.chars().all(|c| c.is_digit(radix)) {
            return None;
        }
        let c = char::from_u32(u32::from_str_radix(digits, radix).ok()?)?;
        return (!c.is_control()).then_some(c);
    }
    match name {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        _ => None,
    }
}

fn fix_stream_title_codepage(s: &str) -> String {
    if !s.chars().any(|c| c as u32 > 0x7F) || !s.chars().all(|c| (c as u32) <= 0x00FF) {
        return s.to_string();
    }
    let bytes: Vec<u8> = s.chars().map(|c| c as u8).collect();
    if let Ok(decoded) = std::str::from_utf8(&bytes) {
        return decoded.to_string();
    }
    if !s.split_whitespace().any(looks_like_codepage_text) {
        return s.to_string();
    }
    redecode_codepage(s, &bytes)
}

/// Re-decode Latin-1-read bytes with the common Windows codepages, keeping the
/// decoding that yields the most characters above U+00FF (the garbled original
/// scores 0, so it is kept when nothing does better).
fn redecode_codepage(s: &str, bytes: &[u8]) -> String {
    // Try common Windows codepages and pick the best result.
    // Score = number of chars above U+00FF. The garbled Latin-1 text always
    // scores 0 (all chars ≤ 0xFF). A correct decoding into Greek, Cyrillic,
    // etc. scores > 0 because those scripts live above U+00FF.
    let codepages = [
        WINDOWS_1253, // Greek
        WINDOWS_1251, // Cyrillic
        WINDOWS_1256, // Arabic
        WINDOWS_1255, // Hebrew
        WINDOWS_1254, // Turkish
        WINDOWS_1252, // Western European
    ];

    let mut best = s.to_string();
    let mut best_score: usize = 0; // original garbled text always scores 0

    for encoding in &codepages {
        let (decoded, _, had_errors) = encoding.decode(bytes);
        if had_errors {
            continue;
        }
        let score = decoded.chars().filter(|&c| c as u32 > 0xFF).count();
        if score > best_score {
            best_score = score;
            best = decoded.into_owned();
        }
    }

    best
}

/// Normalize one tag string for ingest: repair its encoding, strip the
/// surrounding whitespace (and the NUL padding some ID3 writers leave), and
/// treat what's left being empty as "no value". Without the trim, " Artist"
/// and "Artist " become separate artist/album/tag rows from the same library.
fn clean_tag(s: &str) -> Option<String> {
    let fixed = fix_encoding(s);
    let trimmed = fixed.trim_matches(|c: char| c.is_whitespace() || c == '\0');
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// Characters that separate several genres inside one genre value.
const GENRE_SEPARATORS: &[char] = &[',', ';', '|', '/', '\0'];

/// Turn a file's (or a server's) genre values into tag names: every value is
/// split on [`GENRE_SEPARATORS`], each part cleaned like any tag string, and
/// repeats dropped (case-insensitively, first spelling kept).
///
/// Splitting is load-bearing, not cosmetic: the tag writer stores a track's
/// whole tag set as one `"A, B"` genre string (`bulk_update_tracks`), and
/// other taggers use `;`, `/` or `|`. Read back as one value, every edit
/// minted a new combined tag ("Pop, Rock") on the next scan.
pub(crate) fn split_genres<I, S>(values: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out: Vec<String> = Vec::new();
    for value in values {
        for part in fix_encoding(value.as_ref()).split(GENRE_SEPARATORS) {
            if let Some(name) = clean_tag(part) {
                let folded = name.to_lowercase();
                if !out.iter().any(|n| n.to_lowercase() == folded) {
                    out.push(name);
                }
            }
        }
    }
    out
}

fn read_tags(path: &Path) -> ParsedTags {
    read_tags_and_lyrics(path).0
}

/// `read_tags`, plus the lyrics embedded in the tags — from the same parse,
/// so the scan reads each file's tags once.
fn read_tags_and_lyrics(path: &Path) -> (ParsedTags, Option<String>) {
    if let Ok(tagged_file) = crate::tag_writer::read_tagged_file(path) {
        let duration_secs = tagged_duration(&tagged_file);
        let lyrics = crate::local_lyrics::embedded_lyrics_in(&tagged_file);
        if let Some(parsed) = parsed_from_tagged(&tagged_file, duration_secs) {
            return (parsed, lyrics);
        }
        // No tag, or a tag with no title — fall through to filename parsing
        return (fallback_from_filename(path, duration_secs), lyrics);
    }
    (fallback_from_filename(path, None), None)
}

fn tagged_duration(tagged_file: &lofty::file::TaggedFile) -> Option<f64> {
    Some(tagged_file.properties().duration().as_secs_f64()).filter(|&d| d > 0.0)
}

/// The fields of a file's embedded tag, or None when it has no tag or the tag
/// has no title (a title is what makes the rest worth trusting over the path).
fn parsed_from_tagged(
    tagged_file: &lofty::file::TaggedFile,
    duration_secs: Option<f64>,
) -> Option<ParsedTags> {
    let tag = tagged_file.primary_tag().or_else(|| tagged_file.first_tag())?;
    let title = tag.title().and_then(|s| clean_tag(&s))?;
    Some(ParsedTags {
        title,
        artist: tag.artist().and_then(|s| clean_tag(&s)),
        album_artist: tag
            .get_string(lofty::tag::ItemKey::AlbumArtist)
            .and_then(clean_tag),
        album: tag.album().and_then(|s| clean_tag(&s)),
        // All genre items, not `tag.genre()` — that is only the first one.
        genres: split_genres(tag.get_strings(lofty::tag::ItemKey::Genre)),
        year: tag.date().map(|d| d.year as i32),
        track_number: tag.track().map(|t| t as i32),
        duration_secs,
        extra_tags: collect_extra_tags(tag),
    })
}

/// Video containers whose embedded tags are read (the MP4 family, which lofty
/// parses). Every other video container — mkv, webm, avi, wmv, and QuickTime
/// .mov, which lofty can't identify — keeps the filename as its title.
const TAGGED_VIDEO_EXTENSIONS: &[&str] = &["mp4", "m4v"];

/// A video file's metadata: its embedded tag when it is an MP4 whose tag
/// carries a title, else the filename as the title with no artist or album.
/// The second value says whether the tag was used.
fn read_video_meta(path: &Path) -> (ParsedTags, bool) {
    let (tags, used, _) = read_video_meta_and_lyrics(path);
    (tags, used)
}

/// `read_video_meta`, plus the lyrics in an MP4's tags (`©lyr`) from the same
/// parse; other containers' tags aren't read, so they have none.
fn read_video_meta_and_lyrics(path: &Path) -> (ParsedTags, bool, Option<String>) {
    let tagged = crate::tag_writer::read_tagged_file(path).ok();
    let duration_secs = tagged.as_ref().and_then(tagged_duration);
    let reads_tags = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| TAGGED_VIDEO_EXTENSIONS.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false);
    let lyrics = if reads_tags { tagged.as_ref().and_then(crate::local_lyrics::embedded_lyrics_in) } else { None };
    let (tags, used) = video_meta_from(path, tagged.as_ref(), duration_secs, reads_tags);
    (tags, used, lyrics)
}

fn video_meta_from(
    path: &Path,
    tagged: Option<&lofty::file::TaggedFile>,
    duration_secs: Option<f64>,
    reads_tags: bool,
) -> (ParsedTags, bool) {
    if reads_tags {
        if let Some(parsed) = tagged.and_then(|f| parsed_from_tagged(f, duration_secs)) {
            return (parsed, true);
        }
    }
    let title = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Unknown").trim().to_string();
    (
        ParsedTags {
            title,
            artist: None,
            album_artist: None,
            album: None,
            genres: Vec::new(),
            year: None,
            track_number: None,
            duration_secs,
            extra_tags: None,
        },
        false,
    )
}

/// Collect tag values that have no dedicated `tracks` column into a JSON object
/// string. ReplayGain values are the primary consumer; the rest is a
/// general-purpose catch-all (composer, ISRC, disc numbers, MusicBrainz IDs, …)
/// surfaced elsewhere later. Returns None when nothing extra is present.
fn collect_extra_tags(tag: &lofty::tag::Tag) -> Option<String> {
    use lofty::tag::ItemKey;
    // (json_key, ItemKey) for everything lofty exposes that isn't already stored
    // in a dedicated column. RG keys use their canonical names so the ReplayGain
    // parser can read them back out of the JSON.
    const KEYS: &[(&str, ItemKey)] = &[
        ("REPLAYGAIN_TRACK_GAIN", ItemKey::ReplayGainTrackGain),
        ("REPLAYGAIN_TRACK_PEAK", ItemKey::ReplayGainTrackPeak),
        ("REPLAYGAIN_ALBUM_GAIN", ItemKey::ReplayGainAlbumGain),
        ("REPLAYGAIN_ALBUM_PEAK", ItemKey::ReplayGainAlbumPeak),
        ("ALBUM_ARTIST", ItemKey::AlbumArtist),
        ("COMPOSER", ItemKey::Composer),
        ("CONDUCTOR", ItemKey::Conductor),
        ("PRODUCER", ItemKey::Producer),
        ("REMIXER", ItemKey::Remixer),
        ("LABEL", ItemKey::Label),
        ("PUBLISHER", ItemKey::Publisher),
        ("ISRC", ItemKey::Isrc),
        ("BARCODE", ItemKey::Barcode),
        ("CATALOG_NUMBER", ItemKey::CatalogNumber),
        ("DISC_NUMBER", ItemKey::DiscNumber),
        ("DISC_TOTAL", ItemKey::DiscTotal),
        ("TRACK_TOTAL", ItemKey::TrackTotal),
        ("BPM", ItemKey::Bpm),
        ("INITIAL_KEY", ItemKey::InitialKey),
        ("MOOD", ItemKey::Mood),
        ("COMMENT", ItemKey::Comment),
        ("LANGUAGE", ItemKey::Language),
        ("RELEASE_DATE", ItemKey::ReleaseDate),
        ("MUSICBRAINZ_RECORDING_ID", ItemKey::MusicBrainzRecordingId),
        ("MUSICBRAINZ_RELEASE_ID", ItemKey::MusicBrainzReleaseId),
        ("MUSICBRAINZ_ARTIST_ID", ItemKey::MusicBrainzArtistId),
        ("COPYRIGHT", ItemKey::CopyrightMessage),
        ("ENCODED_BY", ItemKey::EncodedBy),
    ];
    let mut map = serde_json::Map::new();
    for (json_key, item_key) in KEYS {
        if let Some(val) = tag.get_string(*item_key).and_then(clean_tag) {
            map.insert((*json_key).to_string(), serde_json::Value::String(val));
        }
    }
    if map.is_empty() {
        None
    } else {
        serde_json::to_string(&serde_json::Value::Object(map)).ok()
    }
}

static FALLBACK_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    vec![
        // Artist - Album - 03 - Title  (all in filename)
        Regex::new(r"^[^/]*/[^/]*/(?P<artist>.+?)\s*-\s*(?P<album>.+?)\s*-\s*(?P<track>\d+)\s*-\s*(?P<title>.+)$").unwrap(),
        // Artist - Album/03 - Title  (artist-album in parent, track-title in filename)
        Regex::new(r"^[^/]*/(?P<artist>[^/]+?)\s*-\s*(?P<album>[^/]+)/(?P<track>\d+)[\s._-]+(?P<title>.+)$").unwrap(),
        // */03 - Title  (track number + title in filename, no artist)
        Regex::new(r"^[^/]*/[^/]*/(?P<track>\d+)\s*-\s*(?P<title>.+)$").unwrap(),
        // */Artist - Title  (artist-title in filename)
        Regex::new(r"^[^/]*/[^/]*/(?P<artist>.+?)\s*-\s*(?P<title>.+)$").unwrap(),
    ]
});

fn fallback_from_filename(path: &Path, duration_secs: Option<f64>) -> ParsedTags {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Unknown").trim();
    let parent = path.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()).unwrap_or("");
    let grandparent = path.parent().and_then(|p| p.parent()).and_then(|p| p.file_name()).and_then(|n| n.to_str()).unwrap_or("");

    // Build "grandparent/parent/stem" for path-based regex matching
    let path_uri = format!("{}/{}/{}", grandparent, parent, stem);

    for regex in FALLBACK_PATTERNS.iter() {
        if let Some(caps) = regex.captures(&path_uri) {
            return ParsedTags {
                title: caps.name("title").map(|m| m.as_str().trim().to_string())
                    .unwrap_or_else(|| stem.to_string()),
                artist: caps.name("artist").map(|m| m.as_str().trim().to_string()),
                album_artist: None,
                album: caps.name("album").map(|m| m.as_str().trim().to_string()),
                genres: Vec::new(),
                year: None,
                track_number: caps.name("track").and_then(|m| m.as_str().parse().ok()),
                duration_secs,
                extra_tags: None,
            };
        }
    }

    // Ultimate fallback (bare filename, no useful folder structure)
    ParsedTags {
        title: stem.to_string(),
        artist: None,
        album_artist: None,
        album: None,
        genres: Vec::new(),
        year: None,
        track_number: None,
        duration_secs,
        extra_tags: None,
    }
}

/// Noise terms to filter out of video filename tags (case-insensitive).
pub(crate) static VIDEO_TAG_NOISE: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    HashSet::from([
        // Resolutions
        "1080p", "720p", "4k", "2160p", "uhd", "hd", "fhd", "qhd", "480p", "360p",
        // Codecs
        "h264", "h265", "hevc", "av1", "vp9", "x264", "x265", "aac", "h.264", "h.265",
        // Sources
        "bluray", "bdrip", "webrip", "hdtv", "dvdrip", "web-dl", "brrip",
        // Other noise
        "official video", "music video", "mv", "hq", "lq", "official", "video",
    ])
});

/// Regex to match bracketed or parenthesized groups in filenames.
static BRACKET_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\(([^)]+)\)|\[([^\]]+)\]").unwrap()
});

/// Extract tags for a video file from bracketed/parenthesized keywords in the filename.
fn extract_video_tags(path: &Path, _collection_root: Option<&str>) -> Vec<String> {
    let mut tags: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
        for cap in BRACKET_RE.captures_iter(stem) {
            let text = cap.get(1).or_else(|| cap.get(2)).map(|m| m.as_str().trim().to_string());
            if let Some(t) = text {
                if t.is_empty() { continue; }
                let lower = t.to_lowercase();
                // Skip if the whole group is noise
                if VIDEO_TAG_NOISE.contains(lower.as_str()) { continue; }
                // Skip if every word in the group is noise
                let words: Vec<&str> = lower.split_whitespace().collect();
                if words.len() > 1 && words.iter().all(|w| VIDEO_TAG_NOISE.contains(w)) { continue; }
                if !seen.contains(&lower) {
                    seen.insert(lower);
                    tags.push(t);
                }
            }
        }
    }

    tags
}

/// One progress report from `scan_folder`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanStep {
    /// First pass: walking the tree to count its media files. `folders` is how
    /// many directories have been walked, so a report moves even through a
    /// subtree with no media in it (artwork, cue sheets, a slow network share).
    Counting { found: u64, folders: u64 },
    /// Second pass: reading tags. `total` is the counting pass's result.
    Scanning { done: u64, total: u64 },
}

pub fn scan_folder(
    db: &Arc<Database>,
    folder_path: &str,
    collection_id: Option<i64>,
    force: bool,
    progress_callback: impl Fn(ScanStep) + Send,
) -> Result<u64, String> {
    // A folder that isn't there (an unmounted share, a disk that's off) must
    // not be scanned: the walk would see nothing and the prune below would
    // remove every track in the collection.
    if let Some(reason) = crate::local_file_status::folder_unreachable_reason(folder_path) {
        log::warn!("Scan refused for {}: {}", folder_path, reason);
        return Err(reason);
    }
    let root = PathBuf::from(folder_path);
    let start = Instant::now();

    // First pass: count files. On a cold HDD or a network share this walk alone
    // can take tens of seconds, so it reports at once (the indicator appears
    // before the first directory is read) and then on a timer checked for every
    // entry walked — unreadable ones included — not only for media hits, or a
    // subtree of non-media files (or a share dropping folders) would leave the
    // readout frozen. A last report carries the final count, which the timer
    // would otherwise skip whenever the walk ends between two ticks.
    const COUNT_REPORT_INTERVAL: Duration = Duration::from_millis(250);
    let mut total: u64 = 0;
    let mut folders: u64 = 0;
    progress_callback(ScanStep::Counting { found: 0, folders: 0 });
    let mut last_count_report = Instant::now();
    for entry in WalkDir::new(&root) {
        if let Ok(entry) = entry {
            let file_type = entry.file_type();
            if file_type.is_dir() {
                folders += 1;
            } else if file_type.is_file()
                && is_media_file(entry.path())
                && entry.metadata().map(|m| m.len() > 0).unwrap_or(false)
            {
                total += 1;
            }
        }
        if last_count_report.elapsed() >= COUNT_REPORT_INTERVAL {
            last_count_report = Instant::now();
            progress_callback(ScanStep::Counting { found: total, folders });
        }
    }
    progress_callback(ScanStep::Counting { found: total, folders });

    info!("Scan started: {} ({} media files found)", folder_path, total);

    // Second pass: process files and collect seen relative paths. Tag reading
    // (the slow file I/O) happens per file with no DB lock held; the DB work is
    // ingested in chunks — one lock and one transaction per INGEST_CHUNK files
    // (see Database::ingest_scanned_files) instead of 6-8 autocommit
    // statements per file.
    const INGEST_CHUNK: usize = 128;
    let mut scanned: u64 = 0;
    let mut seen_paths: HashSet<String> = HashSet::with_capacity(total as usize);
    let mut pending: Vec<crate::db::ScannedFileMeta> = Vec::with_capacity(INGEST_CHUNK);
    let mut lyrics_index = crate::local_lyrics::LyricsIndex::default();
    for entry in WalkDir::new(&root)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file() && is_media_file(e.path()) && e.metadata().map(|m| m.len() > 0).unwrap_or(false))
    {
        let path = entry.path();
        let relative = path.strip_prefix(&root).unwrap_or(path).to_string_lossy().to_string();
        seen_paths.insert(relative);
        if let Some(meta) = prepare_media_file(db, path, collection_id, Some(folder_path), force, Some(&mut lyrics_index)) {
            pending.push(meta);
            if pending.len() >= INGEST_CHUNK {
                if let Err(e) = db.ingest_scanned_files(&pending, collection_id) {
                    log::warn!("Failed to ingest scan chunk: {}", e);
                }
                pending.clear();
            }
        }
        scanned += 1;
        if scanned % 10 == 0 || scanned == total {
            progress_callback(ScanStep::Scanning { done: scanned, total });
        }
    }
    if !pending.is_empty() {
        if let Err(e) = db.ingest_scanned_files(&pending, collection_id) {
            log::warn!("Failed to ingest final scan chunk: {}", e);
        }
    }

    // Delete tracks whose files no longer exist on disk — unless the folder
    // went away during the walk (a share dropping mid-scan), when "not seen"
    // means "couldn't look", not "deleted". What the walk ingested stays; the
    // callers still rebuild search and counts on the error.
    let mut removed: u64 = 0;
    if let Some(reason) = crate::local_file_status::folder_unreachable_reason(folder_path) {
        log::warn!("Scan of {} lost its folder ({}) — nothing removed", folder_path, reason);
        return Err(reason);
    }
    if let Some(cid) = collection_id {
        if let Ok(db_paths) = db.get_local_track_paths_for_collection(cid) {
            let missing: Vec<String> = db_paths.into_iter().filter(|p| !seen_paths.contains(p)).collect();
            if !missing.is_empty() {
                removed = missing.len() as u64;
                info!("Deleting {} tracks no longer on disk", removed);
                let _ = db.delete_tracks_by_paths_in_collection(cid, &missing);
            }
        }
    }

    let elapsed = start.elapsed();
    info!("Scan complete: {} files in {:.1}s", scanned, elapsed.as_secs_f64());
    Ok(removed)
}

/// Ingest one media file. Returns the upserted track's id, or `None` when the
/// file was skipped (0-byte, unchanged since last scan) or the upsert failed.
/// Single-file entry point (downloads, watch paths) — the folder scan goes
/// through `prepare_media_file` + chunked `ingest_scanned_files` instead.
pub fn process_media_file(db: &Arc<Database>, path: &Path, collection_id: Option<i64>, collection_root: Option<&str>) -> Option<i64> {
    let meta = prepare_media_file(db, path, collection_id, collection_root, false, None)?;
    match db.ingest_scanned_files(std::slice::from_ref(&meta), collection_id) {
        Ok(ids) => ids.into_iter().next().flatten(),
        Err(e) => {
            log::warn!("Failed to ingest {}: {}", meta.relative_path, e);
            None
        }
    }
}

/// `process_media_file`, also reporting whether the file was new to the
/// library — no row for its path before this call. That is what decides a
/// `track-added` event (`commands::emit_track_added`); an updated row is not
/// an addition.
pub fn ingest_media_file(db: &Arc<Database>, path: &Path, collection_id: Option<i64>, collection_root: Option<&str>) -> Option<(i64, bool)> {
    let relative_path = match collection_root {
        Some(root) => stored_relative_path(path, root),
        None => path.to_string_lossy().to_string(),
    };
    let is_new = db.get_track_scan_state_by_path(&relative_path, collection_id).is_none();
    process_media_file(db, path, collection_id, collection_root).map(|id| (id, is_new))
}

/// `process_media_file`, but re-reading the file even when its mtime says it
/// is unchanged — for a file swapped in under an existing row (the assistant's
/// replace), whose copied-in bytes can carry an mtime OLDER than the one the
/// row stored. Upserts by `(collection_id, path)`, so the row keeps its id.
/// The form a local track's `tracks.path` is stored in: the path relative to
/// its collection root, with the PLATFORM's separators (`\` on Windows).
/// `UNIQUE(collection_id, path)` compares strings, so anything that writes a
/// path a scan will later upsert must produce exactly this form — a `/` path
/// written by a replace or a move made the next re-read insert a second row
/// for the same file (`Database::repair_separator_duplicates` cleans those up).
pub fn stored_relative_path(path: &Path, root: &str) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().to_string()
}

/// A `/`-joined relative path in the stored form (see `stored_relative_path`).
pub fn native_relative_path(rel: &str) -> String {
    if std::path::MAIN_SEPARATOR == '/' {
        rel.to_string()
    } else {
        rel.replace('/', std::path::MAIN_SEPARATOR_STR)
    }
}

pub fn reprocess_media_file(db: &Arc<Database>, path: &Path, collection_id: Option<i64>, collection_root: Option<&str>) -> Option<i64> {
    let meta = prepare_media_file(db, path, collection_id, collection_root, true, None)?;
    match db.ingest_scanned_files(std::slice::from_ref(&meta), collection_id) {
        Ok(ids) => ids.into_iter().next().flatten(),
        Err(e) => {
            log::warn!("Failed to re-ingest {}: {}", meta.relative_path, e);
            None
        }
    }
}

/// Everything `process_media_file` did up to (but not including) the DB
/// writes: the mtime fast-path check, tag reading, video probing. Returns
/// `None` when the file should be skipped. The DB is only touched for the
/// one scan-state read; the writes happen in `Database::ingest_scanned_files`
/// so a folder scan can batch them into chunked transactions.
fn prepare_media_file(
    db: &Arc<Database>,
    path: &Path,
    collection_id: Option<i64>,
    collection_root: Option<&str>,
    force: bool,
    lyrics_index: Option<&mut crate::local_lyrics::LyricsIndex>,
) -> Option<crate::db::ScannedFileMeta> {
    // Compute relative path by stripping collection root
    let relative_path = match collection_root {
        Some(root) => stored_relative_path(path, root),
        None => path.to_string_lossy().to_string(),
    };

    let metadata = std::fs::metadata(path).ok();

    // Skip 0-byte files
    if metadata.as_ref().map(|m| m.len() == 0).unwrap_or(false) {
        return None;
    }
    let modified_at = metadata
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64);

    // Skip if file hasn't changed since last scan. Exceptions: re-read an audio file
    // whose row predates the extra_tags backfill (extra_tags still NULL) even when
    // the mtime is unchanged, so existing libraries fill in on the next scan (video
    // files keep the plain mtime skip — most carry no tag, so their extra_tags
    // stays NULL and they would be re-read on every scan); and a
    // `force` scan (the user's "Full rescan") re-reads everything — the recovery
    // path for tags edited without an mtime bump and for re-keying albums by
    // ALBUMARTIST on rows scanned before that tag was honored.
    let scan_state = db.get_track_scan_state_by_path(&relative_path, collection_id);
    let stored_modified = scan_state.and_then(|(m, _)| m);
    let needs_tag_backfill = !is_video_file(path)
        && scan_state.map(|(_, has_extra)| !has_extra).unwrap_or(false);
    if let (Some(stored), Some(current)) = (stored_modified, modified_at) {
        if stored >= current && !needs_tag_backfill && !force {
            return None; // Unchanged and already processed for tags
        }
        info!("Updated file: {}", relative_path);
    } else if stored_modified.is_some() {
        info!("Updated file: {}", relative_path);
    } else {
        info!("New file: {}", relative_path);
    }

    let format = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase());

    let file_size = metadata.map(|m| m.len() as i64);

    // Video: an MP4 with a titled tag is read like an audio file; anything else
    // takes its title from the filename (see `read_video_meta`).
    if is_video_file(path) {
        let (tags, embedded, video_lyrics) = read_video_meta_and_lyrics(path);
        let mut tag_names = tags.genres;
        for t in extract_video_tags(path, collection_root) {
            if !tag_names.iter().any(|n| n.eq_ignore_ascii_case(&t)) {
                tag_names.push(t);
            }
        }
        return Some(crate::db::ScannedFileMeta {
            relative_path,
            title: tags.title,
            artist: tags.artist,
            album_artist: tags.album_artist,
            album: tags.album,
            year: tags.year,
            track_number: tags.track_number,
            duration_secs: tags.duration_secs,
            format,
            file_size,
            modified_at,
            tag_names,
            extra_tags: tags.extra_tags,
            write_extra_tags: embedded,
            lyrics: scanned_lyrics(path, video_lyrics, lyrics_index),
        });
    }

    let (tags, embedded_lyrics) = read_tags_and_lyrics(path);
    let lyrics = scanned_lyrics(path, embedded_lyrics, lyrics_index);
    Some(crate::db::ScannedFileMeta {
        relative_path,
        title: tags.title,
        artist: tags.artist,
        album_artist: tags.album_artist,
        album: tags.album,
        year: tags.year,
        track_number: tags.track_number,
        duration_secs: tags.duration_secs,
        format,
        file_size,
        modified_at,
        tag_names: tags.genres,
        extra_tags: tags.extra_tags,
        write_extra_tags: true,
        lyrics,
    })
}

/// A file's lyrics as the scan stores them (`track_lyrics`): the same probe
/// and priority as `local_lyrics::probe_local_lyrics`, with the tag lyrics
/// already read. This is the only place the scan reads lyrics, and it runs
/// only for a file whose tags are being read (new, changed, or a Full Rescan).
/// A folder scan passes its `LyricsIndex`, so each folder is listed once
/// instead of trying up to six file names per track (a round trip each on a
/// network share); a single-file ingest probes the names directly.
fn scanned_lyrics(
    path: &Path,
    embedded: Option<String>,
    index: Option<&mut crate::local_lyrics::LyricsIndex>,
) -> Option<(String, &'static str)> {
    let found = match index {
        Some(index) => index.probe(path, embedded),
        None => crate::local_lyrics::probe_with_embedded(path, embedded),
    };
    found.map(|l| (l.text, l.source))
}

/// Metadata for a file being added straight to the queue via a file-manager
/// drop, without going through a collection scan. Reuses the scanner's tag
/// reading so drag-dropped files parse identically to scanned ones.
pub struct DroppedMedia {
    pub title: String,
    pub artist: Option<String>,
    /// ALBUMARTIST when the file carries one (None otherwise) — lets queue
    /// surfaces resolve album art/navigation by the album's artist.
    pub album_artist: Option<String>,
    pub album: Option<String>,
    pub duration_secs: Option<f64>,
    /// Lower-cased file extension (mp3, flac, mp4, …), or None if absent.
    pub format: Option<String>,
}

/// Read queue-ready metadata for a single media file. Mirrors
/// `process_media_file`'s split: video files go through `read_video_meta` (an
/// MP4's titled tag, else the filename as title); audio files go through
/// the full `read_tags` path (embedded tags, then filename fallback).
pub fn read_dropped_media(path: &Path) -> DroppedMedia {
    let format = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase());

    if is_video_file(path) {
        let (tags, _) = read_video_meta(path);
        return DroppedMedia {
            title: tags.title,
            artist: tags.artist,
            album_artist: tags.album_artist,
            album: tags.album,
            duration_secs: tags.duration_secs,
            format,
        };
    }

    let tags = read_tags(path);
    DroppedMedia {
        title: tags.title,
        artist: tags.artist,
        album_artist: tags.album_artist,
        album: tags.album,
        duration_secs: tags.duration_secs,
        format,
    }
}

/// Expand a dropped path into the media files it contains. A file resolves to
/// itself when it's a supported media file (else nothing); a directory is
/// walked recursively for media files (sorted by path for stable ordering,
/// 0-byte files skipped — matching `scan_folder`).
pub fn collect_dropped_media(path: &Path) -> Vec<PathBuf> {
    if path.is_file() {
        return if is_media_file(path) { vec![path.to_path_buf()] } else { Vec::new() };
    }
    if path.is_dir() {
        let mut files: Vec<PathBuf> = WalkDir::new(path)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_type().is_file()
                    && is_media_file(e.path())
                    && e.metadata().map(|m| m.len() > 0).unwrap_or(false)
            })
            .map(|e| e.path().to_path_buf())
            .collect();
        files.sort();
        return files;
    }
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A malformed date must cost the date, not the tag: lofty's default mode
    /// failed the whole file, and the path fallback then read a
    /// `1987 - Album` folder as artist "1987" with the filename as title.
    #[test]
    fn test_read_tags_survives_a_malformed_date() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("1987 - Πάρτυ Στο 13ο Όροφο");
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("02 Tripes - I Proti Fora.mp3");
        std::fs::write(&path, crate::tag_writer::mp3_with_malformed_date("Η Πρώτη Φορά", "Τρύπες")).unwrap();

        let tags = read_tags(&path);
        assert_eq!(tags.title, "Η Πρώτη Φορά");
        assert_eq!(tags.artist.as_deref(), Some("Τρύπες"));
        assert_eq!(tags.year, None);
    }

    /// End-to-end scan through the chunked ingest path: file count crosses
    /// INGEST_CHUNK (128) so both the full-chunk flush and the final partial
    /// chunk run; the garbage bytes make lofty fail so titles/artists come
    /// from the filename-parse fallback; a rescan takes the mtime fast path
    /// (no duplicates), and a deleted file is pruned.
    #[test]
    fn test_scan_folder_ingests_in_chunks_and_prunes() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for i in 0..130 {
            std::fs::write(root.join(format!("Artist {i:03} - Song {i:03}.mp3")), b"not really audio").unwrap();
        }
        let db = Arc::new(Database::new_in_memory().unwrap());
        let collection = db
            .add_collection("local", "t", Some(root.to_str().unwrap()), None, None, None, None, None)
            .unwrap();

        let removed = scan_folder(&db, root.to_str().unwrap(), Some(collection.id), false, |_| {}).unwrap();
        assert_eq!(removed, 0);
        assert_eq!(db.get_track_count_for_collection(collection.id).unwrap(), 130);

        // Filename-parse fallback landed artist + title through the batch path.
        let track = db
            .find_track_by_metadata("Song 000", Some("Artist 000"), None)
            .unwrap()
            .expect("scanned track should be findable by parsed metadata");
        assert_eq!(track.title, "Song 000");

        // Unchanged rescan: mtime fast path, still 130 rows.
        let removed = scan_folder(&db, root.to_str().unwrap(), Some(collection.id), false, |_| {}).unwrap();
        assert_eq!(removed, 0);
        assert_eq!(db.get_track_count_for_collection(collection.id).unwrap(), 130);

        // A file removed from disk is pruned on the next scan.
        std::fs::remove_file(root.join("Artist 000 - Song 000.mp3")).unwrap();
        let removed = scan_folder(&db, root.to_str().unwrap(), Some(collection.id), false, |_| {}).unwrap();
        assert_eq!(removed, 1);
        assert_eq!(db.get_track_count_for_collection(collection.id).unwrap(), 129);
    }

    /// A collection whose folder isn't there (an unmounted share, a disk that's
    /// off) is not scanned: the walk would find nothing and the prune would
    /// remove every track. The scan reports why and the rows stay.
    #[test]
    fn test_scan_of_an_unreachable_folder_removes_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("share");
        std::fs::create_dir(&root).unwrap();
        for i in 0..3 {
            std::fs::write(root.join(format!("Artist - Song {i}.mp3")), b"not really audio").unwrap();
        }
        let db = Arc::new(Database::new_in_memory().unwrap());
        let collection = db
            .add_collection("local", "t", Some(root.to_str().unwrap()), None, None, None, None, None)
            .unwrap();
        scan_folder(&db, root.to_str().unwrap(), Some(collection.id), false, |_| {}).unwrap();
        assert_eq!(db.get_track_count_for_collection(collection.id).unwrap(), 3);

        std::fs::rename(&root, tmp.path().join("elsewhere")).unwrap();
        let err = scan_folder(&db, root.to_str().unwrap(), Some(collection.id), false, |_| {}).unwrap_err();
        assert!(err.contains("doesn’t exist"), "{err}");
        assert_eq!(db.get_track_count_for_collection(collection.id).unwrap(), 3);
    }

    /// Lyrics files are read only when the scan reads the file's tags: a new
    /// file stores its lyrics, an unchanged one is left alone on an ordinary
    /// rescan (a deleted .lrc goes unnoticed), and a Full Rescan re-reads them
    /// and drops the song's cached lyrics when they changed.
    #[test]
    fn test_lyrics_are_stored_by_the_scan_and_refreshed_by_a_full_rescan() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::write(root.join("Wipers - Dream.mp3"), b"not really audio").unwrap();
        std::fs::write(root.join("Wipers - Dream.lrc"), "[00:46.40]Just a dream\n").unwrap();
        let db = Arc::new(Database::new_in_memory().unwrap());
        let collection = db
            .add_collection("local", "t", Some(root.to_str().unwrap()), None, None, None, None, None)
            .unwrap();
        let scan = |force| scan_folder(&db, root.to_str().unwrap(), Some(collection.id), force, |_| {}).unwrap();

        scan(false);
        let track = db.find_track_by_metadata("Dream", Some("Wipers"), None).unwrap().unwrap();
        let stored = db.get_track_lyrics(track.id).unwrap().expect("probed");
        assert_eq!(stored.text.as_deref(), Some("[00:46.40]Just a dream\n"));
        assert_eq!(stored.source.as_deref(), Some("sidecar"));

        // What a view cached from the file.
        let types = db.info_get_types_for_entity("track").unwrap();
        let core_id = types.iter().find(|t| t.0 == "lyrics").unwrap().5[0].1;
        db.info_upsert_value(core_id, "track:Wipers:Dream", r#"{"text":"x","kind":"synced"}"#, "ok").unwrap();

        // This stand-in file has no tags, so its extra_tags stays NULL and the
        // backfill rule would re-read it on every scan; a real tagged file's
        // row carries them. Set them, so the mtime fast path applies.
        db.set_track_extra_tags(track.id, Some("{}")).unwrap();
        std::fs::remove_file(root.join("Wipers - Dream.lrc")).unwrap();
        scan(false);
        assert!(db.get_track_lyrics(track.id).unwrap().unwrap().text.is_some(), "an ordinary rescan doesn't read lyrics");
        assert_eq!(db.info_get_values_for_entity("track:Wipers:Dream").unwrap().len(), 1);

        scan(true);
        assert_eq!(db.get_track_lyrics(track.id).unwrap().unwrap().text, None, "a Full Rescan notices the .lrc is gone");
        assert!(db.info_get_values_for_entity("track:Wipers:Dream").unwrap().is_empty(), "the stale cached copy is dropped");
    }

    /// A change the scan finds drops the local-files row, misses and plain
    /// answers — never a synced copy another provider holds, which is where an
    /// edit or an import lives.
    #[test]
    fn test_a_lyrics_change_keeps_another_providers_synced_copy() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::write(root.join("Wipers - Dream.mp3"), b"not really audio").unwrap();
        std::fs::write(root.join("Wipers - Dream.txt"), "Just a dream\n").unwrap();
        let db = Arc::new(Database::new_in_memory().unwrap());
        db.info_sync_types(&[
            ("lyrics".into(), "Lyrics".into(), "track".into(), "lyrics".into(), "lrclib".into(), 7776000, 200, 100, String::new()),
            ("lyrics".into(), "Lyrics".into(), "track".into(), "lyrics".into(), "lyrics-ovh".into(), 7776000, 200, 300, String::new()),
        ])
        .unwrap();
        let rows = db.info_get_types_for_entity("track").unwrap().into_iter().find(|t| t.0 == "lyrics").unwrap().5;
        let id_of = |p: &str| rows.iter().find(|(pid, _)| pid == p).map(|(_, id)| *id).unwrap();
        let (core, lrclib, ovh) = (id_of("core:local-lyrics"), id_of("lrclib"), id_of("lyrics-ovh"));
        let collection = db
            .add_collection("local", "t", Some(root.to_str().unwrap()), None, None, None, None, None)
            .unwrap();
        let key = "track:Wipers:Dream";
        // The user's hand-saved synced edit, and a plain web answer.
        db.info_upsert_value(lrclib, key, r#"{"text":"[00:46.40]Just a dream","kind":"synced"}"#, "ok").unwrap();
        db.info_upsert_value(ovh, key, r#"{"text":"Just a dream","kind":"plain"}"#, "ok").unwrap();
        db.info_upsert_value(core, key, r#"{"text":"old","kind":"plain","local":true}"#, "ok").unwrap();

        // First probe finds lyrics: a change.
        scan_folder(&db, root.to_str().unwrap(), Some(collection.id), false, |_| {}).unwrap();
        let left: Vec<i64> = db.info_get_values_for_entity(key).unwrap().into_iter().map(|r| r.0).collect();
        assert_eq!(left, vec![lrclib], "only the synced copy another provider saved is kept");
    }

    /// The scan's folder listing finds what the direct probe finds: a name in
    /// another case, a `Lyrics/` folder file, and an empty `.lrc` skipped.
    #[test]
    fn test_lyrics_index_finds_what_the_direct_probe_finds() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let a = root.join("a.mp3");
        let b = root.join("b.mp3");
        let c = root.join("c.mp3");
        for p in [&a, &b, &c] {
            std::fs::write(p, b"x").unwrap();
        }
        std::fs::write(root.join("A.LRC"), "[00:01.00]a\n").unwrap();
        std::fs::create_dir(root.join("Lyrics")).unwrap();
        std::fs::write(root.join("Lyrics").join("b.txt"), "b words\n").unwrap();
        std::fs::write(root.join("c.lrc"), "").unwrap();
        std::fs::write(root.join("c.txt"), "c words\n").unwrap();

        let mut index = crate::local_lyrics::LyricsIndex::default();
        for p in [&a, &b, &c] {
            let listed = index.probe(p, None).map(|l| (l.text, l.source));
            let direct = crate::local_lyrics::probe_with_embedded(p, None).map(|l| (l.text, l.source));
            assert!(listed.is_some(), "{} has lyrics", p.display());
            if p != &a {
                // `A.LRC` is found by the direct probe only on a case-insensitive volume.
                assert_eq!(listed, direct, "{}", p.display());
            }
        }
        assert_eq!(index.probe(&b, None).unwrap().source, "folder");
        assert_eq!(index.probe(&c, None).unwrap().text, "c words\n");
    }

    /// Offline Full Rescan of a REAL profile DB — no app, no webview. For
    /// verifying what a rescan does to an actual library (e.g. how the
    /// ALBUMARTIST re-keying lands) before shipping. Recipe:
    ///
    ///   VIBOPLR_RESCAN_DIR="$HOME/Library/Application Support/com.alex.viboplr/profiles/dev-1" \
    ///     cargo test probe_full_rescan_profile_db -- --ignored --nocapture
    ///
    /// Opens `{dir}/viboplr.db` — which runs init + migrations, exactly like an
    /// app launch — force-rescans every enabled local collection, then rebuilds
    /// FTS and counts, exactly like the app's resync tail. MUTATES that DB; run
    /// it against a copy, never a live profile.
    #[test]
    #[ignore]
    fn probe_full_rescan_profile_db() {
        let dir = match std::env::var("VIBOPLR_RESCAN_DIR") {
            Ok(d) => d,
            Err(_) => {
                eprintln!("set VIBOPLR_RESCAN_DIR to a profile directory containing viboplr.db");
                return;
            }
        };
        let db = Arc::new(Database::new(std::path::Path::new(&dir)).expect("open profile db"));
        for c in db.get_collections().expect("collections") {
            if c.kind != "local" || !c.enabled {
                eprintln!("skipping {} ({}, enabled={})", c.name, c.kind, c.enabled);
                continue;
            }
            let Some(path) = c.path.clone() else { continue };
            eprintln!("force-rescanning '{}' at {}", c.name, path);
            let start = std::time::Instant::now();
            let removed = scan_folder(&db, &path, Some(c.id), true, |step| {
                if let ScanStep::Scanning { done, total } = step {
                    if done % 1000 == 0 {
                        eprintln!("  {}/{}", done, total);
                    }
                }
            }).expect("scan");
            eprintln!("  done in {:.1}s ({} pruned)", start.elapsed().as_secs_f64(), removed);
        }
        db.rebuild_fts().expect("rebuild fts");
        db.recompute_counts().expect("recompute counts");
        eprintln!("rescan complete");
    }

    /// `force: true` (the "Full rescan" action) bypasses the mtime fast path and
    /// re-reads every unchanged file, re-asserting the on-disk truth over the DB
    /// row — the convergence path for tags edited without an mtime bump and for
    /// re-keying albums by ALBUMARTIST on rows scanned before the tag was
    /// honored. `force: false` keeps the skip (pinned above).
    #[test]
    fn test_force_scan_reingests_unchanged_files() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::write(root.join("Artist - Song.mp3"), b"not really audio").unwrap();
        let db = Arc::new(Database::new_in_memory().unwrap());
        let collection = db
            .add_collection("local", "t", Some(root.to_str().unwrap()), None, None, None, None, None)
            .unwrap();
        scan_folder(&db, root.to_str().unwrap(), Some(collection.id), false, |_| {}).unwrap();

        // Drift the row away from the file: a non-NULL extra_tags the file (a
        // garbage byte blob lofty can't read → filename fallback → extra_tags
        // NULL) would never produce. Non-NULL also disarms the extra_tags
        // backfill exception, so only `force` can trigger a re-read.
        let track = db
            .find_track_by_metadata("Song", Some("Artist"), None)
            .unwrap()
            .expect("scanned track");
        db.set_track_extra_tags(track.id, Some("{}")).unwrap();
        let has_extra = |db: &Arc<Database>| {
            db.get_track_scan_state_by_path("Artist - Song.mp3", Some(collection.id))
                .expect("row exists")
                .1
        };
        assert!(has_extra(&db));

        // Ordinary rescan: mtime unchanged, row untouched.
        scan_folder(&db, root.to_str().unwrap(), Some(collection.id), false, |_| {}).unwrap();
        assert!(has_extra(&db), "mtime fast path must skip the unchanged file");

        // Force rescan: the file is re-read and the row re-asserted from disk.
        scan_folder(&db, root.to_str().unwrap(), Some(collection.id), true, |_| {}).unwrap();
        assert!(!has_extra(&db), "force must re-read and re-assert the file");
    }

    /// `track-added` keys on this: only the first ingest of a path is new.
    #[test]
    fn test_ingest_media_file_reports_only_a_new_row_as_new() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let file = root.join("Artist - Song.mp3");
        std::fs::write(&file, b"not really audio").unwrap();
        let db = Arc::new(Database::new_in_memory().unwrap());
        let collection = db
            .add_collection("local", "t", Some(root.to_str().unwrap()), None, None, None, None, None)
            .unwrap();
        let root_str = root.to_str().unwrap();

        let (id, is_new) = ingest_media_file(&db, &file, Some(collection.id), Some(root_str)).expect("ingested");
        assert!(is_new, "first ingest of a path creates the row");

        // Unreadable tags leave extra_tags NULL, so the backfill exception
        // re-reads the unchanged file: same row, not an addition.
        let (again, is_new) = ingest_media_file(&db, &file, Some(collection.id), Some(root_str)).expect("re-read");
        assert_eq!(again, id);
        assert!(!is_new, "an existing row is an update, not an addition");
    }

    /// The counting pass reports first — at once, before the walk — and last
    /// with its final count; the scan's reports all carry that total, ending on
    /// `total / total`.
    #[test]
    fn test_scan_reports_counting_then_scanning() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..25 {
            std::fs::write(dir.path().join(format!("Artist - Song {i:02}.mp3")), b"not really mp3").unwrap();
        }
        let db = Arc::new(Database::new_in_memory().unwrap());
        let collection = db
            .add_collection("local", "t", Some(dir.path().to_str().unwrap()), None, None, None, None, None)
            .unwrap();
        let reports = std::sync::Mutex::new(Vec::new());
        scan_folder(&db, dir.path().to_str().unwrap(), Some(collection.id), false, |step| {
            reports.lock().unwrap().push(step);
        }).unwrap();
        let reports = reports.into_inner().unwrap();
        assert_eq!(reports.first(), Some(&ScanStep::Counting { found: 0, folders: 0 }));
        let first_scan = reports
            .iter()
            .position(|s| matches!(s, ScanStep::Scanning { .. }))
            .expect("scan reports");
        assert!(reports[..first_scan].iter().all(|s| matches!(s, ScanStep::Counting { .. })));
        // The final count lands before the scan starts, however fast the walk.
        assert_eq!(reports[first_scan - 1], ScanStep::Counting { found: 25, folders: 1 });
        assert!(reports[first_scan..].iter().all(|s| matches!(s, ScanStep::Scanning { total: 25, .. })));
        assert_eq!(reports.last(), Some(&ScanStep::Scanning { done: 25, total: 25 }));
    }

    #[test]
    fn test_is_media_file_audio() {
        for ext in &[
            "mp3", "flac", "aac", "m4a", "wav", "opus", "alac", "wma", "ogg", "oga", "spx", "aiff",
            "aif", "aifc", "ape", "wv", "tta", "dsf", "dff", "mpc", "mka", "caf",
        ] {
            let path = PathBuf::from(format!("song.{}", ext));
            assert!(is_media_file(&path), "expected {} to be media", ext);
        }
    }

    #[test]
    fn test_is_media_file_video() {
        for ext in &["mp4", "m4v", "mov", "webm"] {
            let path = PathBuf::from(format!("video.{}", ext));
            assert!(is_media_file(&path), "expected {} to be media", ext);
        }
    }

    #[test]
    fn test_is_media_file_case_insensitive() {
        assert!(is_media_file(Path::new("song.MP3")));
        assert!(is_media_file(Path::new("song.Flac")));
    }

    #[test]
    fn test_is_media_file_rejects_non_media() {
        for ext in &["txt", "jpg", "png", "pdf", "doc", "exe", "rs"] {
            let path = PathBuf::from(format!("file.{}", ext));
            assert!(!is_media_file(&path), "expected {} to NOT be media", ext);
        }
    }

    #[test]
    fn test_is_media_file_no_extension() {
        assert!(!is_media_file(Path::new("README")));
    }

    #[test]
    fn test_fallback_artist_album_track_title() {
        // "Artist - Album - 03 - Title" pattern (all in filename)
        let path = Path::new("/Music/Unknown/Pink Floyd - Dark Side - 03 - Time.mp3");
        let tags = fallback_from_filename(path, Some(300.0));
        assert_eq!(tags.title, "Time");
        assert_eq!(tags.artist.as_deref(), Some("Pink Floyd"));
        assert_eq!(tags.album.as_deref(), Some("Dark Side"));
        assert_eq!(tags.track_number, Some(3));
        assert_eq!(tags.duration_secs, Some(300.0));
    }

    #[test]
    fn test_fallback_artist_title() {
        // "Artist - Title" pattern in filename
        let path = Path::new("/Music/Unknown/Radiohead - Creep.mp3");
        let tags = fallback_from_filename(path, None);
        assert_eq!(tags.title, "Creep");
        assert_eq!(tags.artist.as_deref(), Some("Radiohead"));
        assert!(tags.album.is_none());
    }

    #[test]
    fn test_fallback_folder_structure() {
        // "Artist - Album/03 - Title" pattern
        let path = Path::new("/Music/Pink Floyd - Dark Side/03 - Time.mp3");
        let tags = fallback_from_filename(path, None);
        assert_eq!(tags.title, "Time");
        assert_eq!(tags.artist.as_deref(), Some("Pink Floyd"));
        assert_eq!(tags.album.as_deref(), Some("Dark Side"));
        assert_eq!(tags.track_number, Some(3));
    }

    #[test]
    fn test_fallback_bare_filename() {
        // No parseable structure — just returns filename as title
        let path = Path::new("/somefile.mp3");
        let tags = fallback_from_filename(path, None);
        assert_eq!(tags.title, "somefile");
        assert!(tags.artist.is_none());
        assert!(tags.album.is_none());
        assert!(tags.track_number.is_none());
    }

    #[test]
    fn test_fallback_trackno_title_not_artist() {
        // "01 - MYSTERY.mp3" in a flat folder should NOT be parsed as Artist: 01, Title: MYSTERY
        // This simulates a file at the root of a scanned folder with no meaningful parent structure
        let path = Path::new("/root/01 - MYSTERY.mp3");
        let tags = fallback_from_filename(path, None);
        assert_eq!(tags.title, "MYSTERY");
        assert!(tags.artist.is_none(), "numeric prefix should not be treated as artist, got: {:?}", tags.artist);
        assert_eq!(tags.track_number, Some(1));
    }

    #[test]
    fn test_fallback_trackno_title_two_digits() {
        // Same pattern with 2-digit track number
        let path = Path::new("/root/12 - Song Name.mp3");
        let tags = fallback_from_filename(path, None);
        assert_eq!(tags.title, "Song Name");
        assert!(tags.artist.is_none(), "numeric prefix should not be treated as artist, got: {:?}", tags.artist);
        assert_eq!(tags.track_number, Some(12));
    }

    #[test]
    fn test_clean_tag_trims_and_drops_empty() {
        assert_eq!(clean_tag("  Radiohead \t"), Some("Radiohead".to_string()));
        assert_eq!(clean_tag("OK Computer\0\0"), Some("OK Computer".to_string()));
        assert_eq!(clean_tag("Massive  Attack"), Some("Massive  Attack".to_string()));
        assert_eq!(clean_tag("   "), None);
        assert_eq!(clean_tag(""), None);
    }

    #[test]
    fn test_split_genres_splits_joined_values() {
        // What the tag writer itself produces from a track's tag set.
        assert_eq!(split_genres(["Pop, Rock"]), vec!["Pop", "Rock"]);
        // Other taggers' separators.
        assert_eq!(split_genres(["Rock; Metal"]), vec!["Rock", "Metal"]);
        assert_eq!(
            split_genres(["Garage Rock|Psychedelic Rock|Rock & Roll"]),
            vec!["Garage Rock", "Psychedelic Rock", "Rock & Roll"]
        );
        assert_eq!(split_genres(["Folk/Rock"]), vec!["Folk", "Rock"]);
        // Several genre items, repeats folded case-insensitively, first spelling kept.
        assert_eq!(split_genres(["rock", "Jazz, Rock", " jazz "]), vec!["rock", "Jazz"]);
        // Blanks and padding vanish; a lone genre is untouched.
        assert_eq!(split_genres(["Ελληνικό Ροκ\0", " , ;"]), vec!["Ελληνικό Ροκ"]);
        assert!(split_genres(Vec::<String>::new()).is_empty());
        assert!(split_genres(None::<&str>).is_empty());
    }

    #[test]
    fn test_fix_encoding_ascii_unchanged() {
        assert_eq!(fix_encoding("Hello World"), "Hello World");
    }

    #[test]
    fn test_fix_encoding_real_unicode_unchanged() {
        // Already proper Unicode (e.g. from a UTF-16 ID3v2 tag) — leave as-is
        assert_eq!(fix_encoding("Θεοί Του Φόβου"), "Θεοί Του Φόβου");
    }

    #[test]
    fn test_stream_title_greek_cp1253_with_ascii_artist() {
        // A Greek station's ICY title: ASCII artist, Greek song, sent in
        // Windows-1253 and read by mpv as Latin-1.
        let (encoded, _, _) = WINDOWS_1253.encode("PANX ROMANA - Αθηνα");
        let garbled: String = encoded.iter().map(|&b| b as char).collect();
        assert_eq!(garbled, "PANX ROMANA - Áèçíá");
        assert_eq!(fix_stream_title_encoding(&garbled), "PANX ROMANA - Αθηνα");
        // The whole-string rule alone misses it.
        assert_eq!(fix_encoding(&garbled), garbled);
    }

    #[test]
    fn test_stream_title_leaves_western_and_unicode_titles_alone() {
        for t in ["Björk - Jóga", "Sigur Rós - Hoppípolla", "Crème Brûlée", "Plain ASCII", "Ξύλινα Σπαθιά - Πρωτοβρόχια"] {
            assert_eq!(fix_stream_title_encoding(t), t);
        }
    }

    #[test]
    fn test_stream_title_utf8_read_as_latin1() {
        let garbled: String = "Αθηνα".as_bytes().iter().map(|&b| b as char).collect();
        assert_eq!(fix_stream_title_encoding(&format!("X - {garbled}")), "X - Αθηνα");
    }

    #[test]
    fn test_stream_title_decodes_html_character_references() {
        // What Icecast 2.4 sent for a Greek title on a Latin-1 mount.
        assert_eq!(
            fix_stream_title_encoding("&#928;&#945;&#955;&#953;&#940; - &#x3A0;&#x3BB;&#x3B7;&#x3B3;&#x3AE;"),
            "Παλιά - Πληγή"
        );
        // Letters Latin-1 does have arrive as themselves beside the codes.
        assert_eq!(fix_stream_title_encoding("Björk - &#920;"), "Björk - Θ");
        assert_eq!(fix_stream_title_encoding("Simon &amp; Garfunkel - Don&apos;t"), "Simon & Garfunkel - Don't");
        // Decoded once, never twice.
        assert_eq!(fix_stream_title_encoding("&amp;#920;"), "&#920;");
    }

    #[test]
    fn test_stream_title_leaves_other_ampersands_alone() {
        for t in ["Simon & Garfunkel - America", "R&B; Soul", "&#; &#x; &#+65; &#0; &#10; &#xD800; &#99999999999;", "A &", "&#920"] {
            assert_eq!(fix_stream_title_encoding(t), t);
        }
    }

    #[test]
    fn test_fix_encoding_greek_cp1253() {
        // Simulate: "Θεοί" in Windows-1253 is bytes [0xC8, 0xE5, 0xEF, 0xDF]
        // Lofty reads them as Latin-1: "Èåïß"
        let (encoded, _, _) = WINDOWS_1253.encode("Θεοί");
        let garbled: String = encoded.iter().map(|&b| b as char).collect();
        assert_eq!(fix_encoding(&garbled), "Θεοί");
    }

    #[test]
    fn test_fix_encoding_cyrillic_cp1251() {
        // Simulate: "Тест" in Windows-1251 (Т=0xD2 is undefined in CP1253, so Greek is skipped)
        let (encoded, _, _) = WINDOWS_1251.encode("Тест");
        let garbled: String = encoded.iter().map(|&b| b as char).collect();
        assert_eq!(fix_encoding(&garbled), "Тест");
    }

    /// Regression: correctly-encoded Latin-1 accents must survive a scan.
    ///
    /// Before the `looks_like_codepage_text` guard, every one of these was
    /// rewritten into Greek on each rescan — "Björk" became "Bjφrk", "Ótta"
    /// became "Σtta" — because the correct reading scores 0 and any codepage
    /// reinterpretation scores higher. Writing the name back through the tag
    /// editor then fed the same string in again, so the corruption was a loop.
    #[test]
    fn test_fix_encoding_latin1_accents_unchanged() {
        for name in [
            "Björk",
            "Sólstafir",
            "João Gilberto / Stan Getz",
            "Gabriel Fauré",
            "Hüsker Dü",
            "Dälek",
            "Niccolò Paganini",
            "Cesária Evora",
            "Bomba Estéreo",
            "César Franck",
            "Celina González",
            "Ótta",
            "Ænima",
            "Crème Brûlée",
            "Señor (Tales of Yankee Power)",
            "Má Vlast - Vltava",
            "Elävä kivi",
            "Próxima Estación: Esperanza",
            "Buying Truth (Tack & Förlåt)",
            "Die Zauberflöte (K. 620) - Overture",
            "Grüße",
        ] {
            assert_eq!(fix_encoding(name), name, "corrupted a valid Latin-1 name");
        }
    }

    /// A short all-Greek field still has to be repaired: the ratio guard passes
    /// it (every letter is high), unlike an accented Latin word.
    #[test]
    fn test_fix_encoding_short_greek_still_fixed() {
        let (encoded, _, _) = WINDOWS_1253.encode("Ναι");
        let garbled: String = encoded.iter().map(|&b| b as char).collect();
        assert_eq!(fix_encoding(&garbled), "Ναι");
    }

    #[test]
    fn test_looks_like_codepage_text_discriminates() {
        // Garbled Greek: every letter above U+007F.
        let (encoded, _, _) = WINDOWS_1253.encode("Στέλιος Καζαντζίδης");
        let garbled: String = encoded.iter().map(|&b| b as char).collect();
        assert!(looks_like_codepage_text(&garbled));
        // Real Latin-1 names: a few accents among ASCII.
        assert!(!looks_like_codepage_text("Björk"));
        assert!(!looks_like_codepage_text("Crème Brûlée"));
        assert!(!looks_like_codepage_text("Grüße"));
        // A single accented letter must never qualify.
        assert!(!looks_like_codepage_text("Ó"));
    }

    #[test]
    fn test_fix_encoding_utf8_in_latin1() {
        // Simulate: UTF-8 bytes for "café" read as Latin-1
        let utf8_bytes = "café".as_bytes();
        let garbled: String = utf8_bytes.iter().map(|&b| b as char).collect();
        assert_eq!(fix_encoding(&garbled), "café");
    }

    #[test]
    fn test_extract_video_tags_no_folders() {
        let path = Path::new("/Music/Concerts/Rock/show.mp4");
        let tags = extract_video_tags(path, Some("/Music"));
        assert!(tags.is_empty()); // folder names are not added as tags
    }

    #[test]
    fn test_extract_video_tags_keywords() {
        let path = Path::new("/videos/Concert (Live) [Acoustic].mp4");
        let tags = extract_video_tags(path, Some("/videos"));
        assert!(tags.contains(&"Live".to_string()));
        assert!(tags.contains(&"Acoustic".to_string()));
    }

    #[test]
    fn test_extract_video_tags_filters_noise() {
        let path = Path::new("/videos/Song (1080p) [H264] (Live).mp4");
        let tags = extract_video_tags(path, Some("/videos"));
        assert!(!tags.iter().any(|t| t.eq_ignore_ascii_case("1080p")));
        assert!(!tags.iter().any(|t| t.eq_ignore_ascii_case("H264")));
        assert!(tags.contains(&"Live".to_string()));
    }

    #[test]
    fn test_extract_video_tags_filters_multi_word_noise() {
        let path = Path::new("/videos/Song [Official Video].mp4");
        let tags = extract_video_tags(path, Some("/videos"));
        assert!(!tags.iter().any(|t| t.eq_ignore_ascii_case("Official Video")));
    }

    #[test]
    fn test_extract_video_tags_deduplicates() {
        // (Live) and [live] in filename should produce only one tag
        let path = Path::new("/root/Concert (Live) [live].mp4");
        let tags = extract_video_tags(path, Some("/root"));
        let live_count = tags.iter().filter(|t| t.to_lowercase() == "live").count();
        assert_eq!(live_count, 1);
    }

    #[test]
    fn test_extract_video_tags_no_collection_root() {
        let path = Path::new("/A/B/video (Live).mp4");
        let tags = extract_video_tags(path, None);
        assert!(tags.contains(&"Live".to_string()));
        assert!(!tags.contains(&"B".to_string())); // folder names not added
    }

    #[test]
    fn test_collect_dropped_media_single_file() {
        let dir = tempfile::tempdir().unwrap();
        let song = dir.path().join("song.mp3");
        std::fs::write(&song, b"data").unwrap();
        let note = dir.path().join("notes.txt");
        std::fs::write(&note, b"data").unwrap();

        // A media file resolves to itself.
        assert_eq!(collect_dropped_media(&song), vec![song.clone()]);
        // A non-media file resolves to nothing.
        assert!(collect_dropped_media(&note).is_empty());
        // A path that doesn't exist resolves to nothing.
        assert!(collect_dropped_media(&dir.path().join("nope.mp3")).is_empty());
    }

    #[test]
    fn test_collect_dropped_media_directory_recursive_sorted() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("sub");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(dir.path().join("b.flac"), b"data").unwrap();
        std::fs::write(dir.path().join("a.mp3"), b"data").unwrap();
        std::fs::write(dir.path().join("cover.jpg"), b"data").unwrap(); // non-media, skipped
        std::fs::write(sub.join("c.m4a"), b"data").unwrap();
        std::fs::write(dir.path().join("empty.mp3"), b"").unwrap(); // 0-byte, skipped

        let found = collect_dropped_media(dir.path());
        let names: Vec<String> = found
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        // Recursive, media-only, 0-byte skipped, sorted by full path.
        assert_eq!(names, vec!["a.mp3", "b.flac", "c.m4a"]);
    }

    #[test]
    fn test_read_dropped_media_video_uses_filename() {
        // A video with no readable tag (here: no file at all) takes its title
        // from the filename; the format is the lower-cased extension.
        let meta = read_dropped_media(Path::new("/clips/My Concert.MP4"));
        assert_eq!(meta.title, "My Concert");
        assert!(meta.artist.is_none());
        assert!(meta.album.is_none());
        assert_eq!(meta.format.as_deref(), Some("mp4"));
    }

    /// A one-second black video with a silent audio track, optionally tagged,
    /// written by the real ffmpeg. None where ffmpeg isn't installed (CI).
    fn make_video(dir: &Path, name: &str, metadata: &[(&str, &str)]) -> Option<PathBuf> {
        if !crate::video_frames::is_ffmpeg_available() {
            eprintln!("ffmpeg not installed; skipping");
            return None;
        }
        let out = dir.join(name);
        let mut cmd = crate::dependencies::command_with_path("ffmpeg");
        cmd.args(["-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=64x64:d=1"])
            .args(["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-shortest"]);
        for (k, v) in metadata {
            cmd.arg("-metadata").arg(format!("{k}={v}"));
        }
        assert!(cmd.arg(&out).status().unwrap().success(), "ffmpeg failed to write {name}");
        Some(out)
    }

    #[test]
    fn test_a_tagged_mp4_video_is_read_from_its_tag() {
        // An MP4 carries a real tag (ffmpeg, yt-dlp and taggers write one), and
        // a titled tag is read the way an audio file's is: title, artist, album
        // artist, album, year, track and genres, instead of the filename.
        let dir = tempfile::tempdir().unwrap();
        let Some(path) = make_video(dir.path(), "01 Oceans.mp4", &[
            ("title", "Oceans"),
            ("artist", "Pearl Jam"),
            ("album_artist", "Pearl Jam"),
            ("album", "MTV Unplugged"),
            ("date", "1992"),
            ("track", "1/7"),
            ("genre", "Rock"),
        ]) else { return };

        let (tags, embedded) = read_video_meta(&path);
        assert!(embedded);
        assert_eq!(tags.title, "Oceans");
        assert_eq!(tags.artist.as_deref(), Some("Pearl Jam"));
        assert_eq!(tags.album_artist.as_deref(), Some("Pearl Jam"));
        assert_eq!(tags.album.as_deref(), Some("MTV Unplugged"));
        assert_eq!(tags.year, Some(1992));
        assert_eq!(tags.track_number, Some(1));
        assert_eq!(tags.genres, vec!["Rock".to_string()]);
        assert!(tags.duration_secs.is_some_and(|d| d > 0.5));

        let dropped = read_dropped_media(&path);
        assert_eq!(dropped.title, "Oceans");
        assert_eq!(dropped.artist.as_deref(), Some("Pearl Jam"));
        assert_eq!(dropped.album.as_deref(), Some("MTV Unplugged"));
    }

    #[test]
    fn test_an_untitled_or_untagged_video_keeps_its_filename() {
        // No title in the tag (or no tag a video container lofty reads) keeps
        // the old behaviour: the filename is the title, nothing else is guessed
        // — a video's name is not "Artist - Title" often enough to parse.
        let dir = tempfile::tempdir().unwrap();
        let Some(mp4) = make_video(dir.path(), "Some Band - Live (Live).mp4", &[("artist", "Some Band")]) else { return };
        let (tags, embedded) = read_video_meta(&mp4);
        assert!(!embedded);
        assert_eq!(tags.title, "Some Band - Live (Live)");
        assert!(tags.artist.is_none());
        assert!(tags.duration_secs.is_some(), "the duration is still read");

        // Tagged, but not an MP4: a Matroska file keeps the filename.
        let Some(mkv) = make_video(dir.path(), "Clip.mkv", &[("title", "Tagged"), ("artist", "X")]) else { return };
        let (tags, embedded) = read_video_meta(&mkv);
        assert!(!embedded);
        assert_eq!(tags.title, "Clip");
        assert!(tags.artist.is_none());
    }

    #[test]
    fn test_read_dropped_media_audio_filename_fallback() {
        // A missing/untagged audio file falls back to filename parsing.
        let meta = read_dropped_media(Path::new("/Music/Radiohead - Creep.mp3"));
        assert_eq!(meta.title, "Creep");
        assert_eq!(meta.artist.as_deref(), Some("Radiohead"));
        assert_eq!(meta.format.as_deref(), Some("mp3"));
    }
}
