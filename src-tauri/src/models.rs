use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Tri-state update for a nullable field. Distinguishes "leave unchanged"
/// from "clear to NULL" from "set to a value" — so a bulk edit can blank a
/// field (sent over the wire as JSON `null`) without it being confused with
/// an omitted (untouched) field.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FieldUpdate<T> {
    Unchanged,
    Clear,
    Set(T),
}

impl<T> FieldUpdate<T> {
    /// Build from a serde "double option" (see `double_option` in commands):
    /// - `None`          (key absent)         => `Unchanged`
    /// - `Some(None)`    (key present, null)  => `Clear`
    /// - `Some(Some(v))` (key present, value) => `Set(v)`
    pub fn from_double_opt(v: Option<Option<T>>) -> Self {
        match v {
            None => FieldUpdate::Unchanged,
            Some(None) => FieldUpdate::Clear,
            Some(Some(x)) => FieldUpdate::Set(x),
        }
    }

    pub fn map<U>(self, f: impl FnOnce(T) -> U) -> FieldUpdate<U> {
        match self {
            FieldUpdate::Unchanged => FieldUpdate::Unchanged,
            FieldUpdate::Clear => FieldUpdate::Clear,
            FieldUpdate::Set(x) => FieldUpdate::Set(f(x)),
        }
    }
}

impl FieldUpdate<String> {
    /// A typed name with its surrounding whitespace trimmed; blank becomes
    /// `Clear`. The library matches names after folding case and accents but
    /// not whitespace, so "Mogwai " would otherwise be a second artist beside
    /// "Mogwai" — the scanner trims every tag for the same reason (`clean_tag`).
    pub fn trimmed_name(self) -> Self {
        match self {
            FieldUpdate::Set(s) => {
                let t = s.trim();
                if t.is_empty() {
                    FieldUpdate::Clear
                } else if t.len() == s.len() {
                    FieldUpdate::Set(s)
                } else {
                    FieldUpdate::Set(t.to_string())
                }
            }
            other => other,
        }
    }

    /// Borrow the inner value as `&str` without consuming the update.
    pub fn as_str_update(&self) -> FieldUpdate<&str> {
        match self {
            FieldUpdate::Unchanged => FieldUpdate::Unchanged,
            FieldUpdate::Clear => FieldUpdate::Clear,
            FieldUpdate::Set(s) => FieldUpdate::Set(s.as_str()),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackQuery {
    pub album_id: Option<i64>,
    pub artist_id: Option<i64>,
    pub tag_id: Option<i64>,
    pub query: Option<String>,
    #[serde(default)]
    pub liked_only: bool,
    pub media_type: Option<String>,
    pub sort_field: Option<String>,
    pub sort_dir: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub sort_chain: Option<Vec<SortKey>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SortKey {
    pub field: String,
    pub dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Artist {
    pub id: i64,
    pub name: String,
    pub track_count: i64,
    pub liked: i32,
    /// Non-empty albums this artist owns as ALBUMARTIST. Only meaningful when
    /// `track_count` is 0 — an album-artist-only artist — which is when the UI
    /// names albums instead of tracks. See `db::artist_album_count_sql`.
    pub album_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Album {
    pub id: i64,
    pub title: String,
    pub artist_id: Option<i64>,
    pub artist_name: Option<String>,
    pub year: Option<i32>,
    pub track_count: i64,
    pub liked: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchAllResults {
    pub artists: Vec<Artist>,
    pub albums: Vec<Album>,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchEntityResult {
    pub tracks: Option<Vec<Track>>,
    pub albums: Option<Vec<Album>>,
    pub artists: Option<Vec<Artist>>,
    pub tags: Option<Vec<Tag>>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Tag {
    pub id: i64,
    pub name: String,
    pub track_count: i64,
    pub liked: i32,
}

/// How a radio station weighs the tracks it can pick from. Mirrors the
/// frontend `RadioTaste` (`utils/radioOptions.ts`); wire format is lowercase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum RadioTaste {
    /// Liked and often-played tracks are drawn more often.
    Favorites,
    /// Uniform: every eligible track is as likely as any other.
    #[default]
    Mixed,
    /// Tracks never played (and not liked) are drawn more often.
    Discovery,
}

/// What `Database::build_radio_station` (and `build_radio_from_hints`)
/// returns: the station, and whether its seed is in the library. When it
/// isn't, `tracks` leaves the seed's slot for the caller (who plays the seed
/// itself) and holds `target - 1` tracks. `picks[i]` says why `tracks[i]` is
/// in the station — shown in the queue row's details, never persisted.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioStation {
    pub seed_in_library: bool,
    pub tracks: Vec<Track>,
    pub picks: Vec<RadioPick>,
}

/// Which pool a radio track came from. Mirrors `QueuePickKind` in
/// `src/utils/queuePick.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RadioPick {
    /// The station's seed.
    Seed,
    /// Another track by the seed's artist (hints radio: a credited artist).
    SameArtist,
    /// Another artist's track sharing a tag with the seed or its artist.
    SharedTag,
    /// Hints radio: an artist the info provider called similar.
    SimilarArtist,
    /// Video station: a video whose title shares the seed's words.
    SimilarTitle,
    /// Video station: any video, nothing closer was left.
    AnyVideo,
}

/// User-facing knobs for `Database::build_radio_for_track`. Every field has a
/// default so an older frontend (or the control API) can omit the whole
/// object and get today's behaviour. Mirrors `utils/radioOptions.ts`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RadioOptions {
    /// Percent of non-seed slots offered to the seed's own artist first
    /// (0–100). `0` keeps the seed's artist out of the station entirely
    /// (the seed itself still opens it).
    pub artist_share: u8,
    pub taste: RadioTaste,
    /// Cap every artist other than the seed's at
    /// `RADIO_SPREAD_MAX_PER_ARTIST` tracks per station.
    pub spread_artists: bool,
}

impl Default for RadioOptions {
    fn default() -> Self {
        Self { artist_share: 50, taste: RadioTaste::Mixed, spread_artists: false }
    }
}

/// Per-artist cap applied by `RadioOptions::spread_artists`.
pub const RADIO_SPREAD_MAX_PER_ARTIST: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Track {
    pub id: i64,
    pub path: String,
    pub title: String,
    pub artist_id: Option<i64>,
    pub artist_name: Option<String>,
    pub album_id: Option<i64>,
    pub album_title: Option<String>,
    pub year: Option<i32>,
    pub track_number: Option<i32>,
    pub duration_secs: Option<f64>,
    pub format: Option<String>,
    pub file_size: Option<i64>,
    pub collection_id: Option<i64>,
    pub collection_name: Option<String>,
    pub liked: i32,
    pub added_at: Option<i64>,
    pub modified_at: Option<i64>,
    /// The album's own artist (`albums.artist_id` — the ALBUMARTIST). Differs
    /// from `artist_name` on compilations; queue/art/navigation surfaces use it
    /// (falling back to `artist_name`) so a VA track points at the merged album.
    pub album_artist_name: Option<String>,
    /// `"audio"` or `"video"` (`tracks.media_type`) — what the track is. The
    /// one answer to "is this a video?"; `format` is only the file's container.
    pub media_type: String,
}

/// A generated "Forgotten favorites" mix on Home, grouped by `tag` (None for
/// the catch-all mix).
#[derive(Debug, Clone, Serialize)]
pub struct TrackMix {
    pub tag: Option<String>,
    pub tracks: Vec<Track>,
}

/// How `search_information_values` matches its query: the whole query as one
/// phrase (the default — the control API's contract), or every term on its own,
/// in the text or the entity's name, with `"quoted runs"` kept as phrases.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InfoMatchMode {
    #[default]
    Phrase,
    AllTerms,
}

/// One match from a search across cached `information_values` (any info type —
/// lyrics, bios, reviews, similar lists, …). Backs the `search_information_values`
/// command / `api.informationTypes.searchValues`. `value` is the raw JSON string
/// as stored (the plugin parses it per its known shape); `snippet` is a short
/// excerpt of the matched text. `track` is the resolved library track, populated
/// only for `entity == "track"` matches when `resolve_tracks` was requested
/// (None when the track isn't in the library).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InfoValueMatch {
    pub type_id: String,
    pub plugin_id: String,
    pub entity: String,
    pub display_kind: String,
    pub entity_key: String,
    pub value: String,
    pub status: String,
    pub fetched_at: i64,
    pub snippet: String,
    pub track: Option<Track>,
}

/// Build an `extra_tags`-style JSON object holding just the ReplayGain keys,
/// under the canonical tag names the scanner uses for file tags. For non-file
/// sources (e.g. OpenSubsonic) that expose RG as numbers. None if every value
/// is absent.
pub fn replaygain_extra_tags_json(
    track_gain: Option<f64>,
    track_peak: Option<f64>,
    album_gain: Option<f64>,
    album_peak: Option<f64>,
) -> Option<String> {
    let mut map = serde_json::Map::new();
    if let Some(v) = track_gain { map.insert("REPLAYGAIN_TRACK_GAIN".to_string(), serde_json::Value::String(v.to_string())); }
    if let Some(v) = track_peak { map.insert("REPLAYGAIN_TRACK_PEAK".to_string(), serde_json::Value::String(v.to_string())); }
    if let Some(v) = album_gain { map.insert("REPLAYGAIN_ALBUM_GAIN".to_string(), serde_json::Value::String(v.to_string())); }
    if let Some(v) = album_peak { map.insert("REPLAYGAIN_ALBUM_PEAK".to_string(), serde_json::Value::String(v.to_string())); }
    if map.is_empty() {
        None
    } else {
        serde_json::to_string(&serde_json::Value::Object(map)).ok()
    }
}

impl Track {
    /// Returns true if this track is not a local file (anything except file://).
    pub fn is_remote(&self) -> bool {
        !self.path.is_empty() && !self.path.starts_with("file://")
    }

    /// Returns the bare filesystem path by stripping the file:// prefix.
    /// Returns None for remote tracks.
    pub fn filesystem_path(&self) -> Option<&str> {
        self.path.strip_prefix("file://")
    }
}

/// Returns true if `bare_path` (a filesystem path with any `file://` prefix
/// already stripped) points at a Windows network share / UNC location.
///
/// Network shares need special handling on Windows for two reasons:
/// - The OS has no Recycle Bin for them, so `trash::delete` cannot honor an
///   undo-able move (callers must permanently delete instead).
/// - `std::fs::canonicalize` turns them into a `\\?\UNC\...` verbatim path that
///   the shell "reveal/select" APIs reject (callers must open the folder a
///   different way).
///
/// UNC paths begin with two separators (`\\server\share` or `//server/share`).
/// A plain triple-slash `file:///foo` URI strips to a single-separator `/foo`,
/// and a local Windows drive strips to `C:\...`, so neither is misclassified.
pub fn is_network_path(bare_path: &str) -> bool {
    bare_path.starts_with("\\\\") || bare_path.starts_with("//")
}

/// True when `path` lives on a network share however it is reached: a UNC path,
/// a mapped Windows drive, or a mounted share on macOS (`/Volumes/…`).
///
/// For telling the user what a folder is. Deletes and the reveal action keep
/// asking `is_network_path`, which means "Windows UNC, no Recycle Bin".
pub fn is_on_network_volume(path: &str) -> bool {
    is_network_path(path) || on_network_mount(path)
}

#[cfg(target_os = "macos")]
fn on_network_mount(path: &str) -> bool {
    is_remote_mount(path, &mounted_volumes())
}

/// The filesystems macOS mounts a server's share with. Named rather than read
/// off a missing `MNT_LOCAL`: macFUSE leaves that flag off disks plugged into
/// the Mac too (NTFS through ntfs-3g, VeraCrypt). An sshfs / rclone mount is
/// macFUSE as well, so it reads as local.
#[cfg(target_os = "macos")]
const NETWORK_FILESYSTEMS: &[&str] = &["smbfs", "nfs", "afpfs", "webdav"];

/// Every mounted volume as (mount point, filesystem type). `MNT_NOWAIT` answers from
/// the kernel's own table: a `statfs` of the path would hang on a share whose
/// server has gone away.
#[cfg(target_os = "macos")]
fn mounted_volumes() -> Vec<(String, String)> {
    // SAFETY: a null buffer only asks for the count; the second call is given
    // the buffer's real size in bytes and returns how many entries it filled.
    unsafe {
        let count = libc::getfsstat(std::ptr::null_mut(), 0, libc::MNT_NOWAIT);
        if count <= 0 {
            return Vec::new();
        }
        // Room for a volume mounted between the two calls.
        let mut buf: Vec<libc::statfs> = Vec::with_capacity(count as usize + 4);
        let bytes = buf.capacity() * std::mem::size_of::<libc::statfs>();
        let filled = libc::getfsstat(buf.as_mut_ptr(), bytes as libc::c_int, libc::MNT_NOWAIT);
        if filled <= 0 {
            return Vec::new();
        }
        buf.set_len((filled as usize).min(buf.capacity()));
        buf.iter()
            .map(|fs| {
                let text = |p| std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned();
                (text(fs.f_mntonname.as_ptr()), text(fs.f_fstypename.as_ptr()))
            })
            .collect()
    }
}

/// The address of the network share `path` is on, as a URL Finder can mount
/// (`smb://alex@nas/other`), while it is mounted. `None` when the path isn't on
/// a mounted share, or the share is one macOS can't be asked to mount by URL.
/// Read from the kernel's mount table, like `is_on_network_volume`.
#[cfg(target_os = "macos")]
pub fn network_share_url(path: &str) -> Option<String> {
    // SAFETY: as in `mounted_volumes`.
    let volumes: Vec<(String, String, String)> = unsafe {
        let count = libc::getfsstat(std::ptr::null_mut(), 0, libc::MNT_NOWAIT);
        if count <= 0 {
            return None;
        }
        let mut buf: Vec<libc::statfs> = Vec::with_capacity(count as usize + 4);
        let bytes = buf.capacity() * std::mem::size_of::<libc::statfs>();
        let filled = libc::getfsstat(buf.as_mut_ptr(), bytes as libc::c_int, libc::MNT_NOWAIT);
        if filled <= 0 {
            return None;
        }
        buf.set_len((filled as usize).min(buf.capacity()));
        buf.iter()
            .map(|fs| {
                let text = |p| std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned();
                (text(fs.f_mntonname.as_ptr()), text(fs.f_fstypename.as_ptr()), text(fs.f_mntfromname.as_ptr()))
            })
            .collect()
    };
    share_url_for(path, &volumes)
}

#[cfg(not(target_os = "macos"))]
pub fn network_share_url(_path: &str) -> Option<String> {
    None
}

/// `network_share_url` over a given mount table of (mount point, filesystem,
/// mounted from): the deepest mount point above `path`, if it is a share.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn share_url_for(path: &str, volumes: &[(String, String, String)]) -> Option<String> {
    let path = std::path::Path::new(path);
    let (_, fs, from) = volumes
        .iter()
        .filter(|(point, _, _)| path.starts_with(point))
        .max_by_key(|(point, _, _)| point.len())?;
    share_url_from(fs, from)
}

/// The URL for a share macOS reports as mounted from `from`. smbfs and afpfs
/// report `//user@host/share` (a password, if one was typed into the URL, is
/// dropped — the keychain holds it), nfs `host:/export`. Only schemes Finder
/// mounts are produced: a webdav share's `https://` would open a browser.
pub fn share_url_from(fs: &str, from: &str) -> Option<String> {
    let scheme = match fs {
        "smbfs" => "smb",
        "afpfs" => "afp",
        "nfs" => {
            let (host, export) = from.split_once(":/")?;
            if host.is_empty() || host.contains('/') {
                return None;
            }
            return Some(format!("nfs://{host}/{export}"));
        }
        _ => return None,
    };
    let rest = from.strip_prefix("//")?;
    let (auth, location) = match rest.split_once('@') {
        Some((auth, location)) => (Some(auth), location),
        None => (None, rest),
    };
    if location.is_empty() || !location.contains('/') {
        return None;
    }
    let user = auth.map(|a| a.split(':').next().unwrap_or(a)).filter(|u| !u.is_empty());
    Some(match user {
        Some(user) => format!("{scheme}://{user}@{location}"),
        None => format!("{scheme}://{location}"),
    })
}

/// Whether `url` is one `connect_drive` may hand to macOS: a share URL of a
/// scheme Finder mounts, nothing else. The URL comes from our own database, but
/// it is re-checked before it reaches `open`.
pub fn is_mountable_share_url(url: &str) -> bool {
    ["smb://", "afp://", "nfs://"].iter().any(|s| url.starts_with(s))
        && !url.chars().any(|c| c.is_control() || c.is_whitespace())
}

/// Whether the volume holding `path` (the deepest mount point above it) is a
/// network share.
#[cfg(target_os = "macos")]
fn is_remote_mount(path: &str, volumes: &[(String, String)]) -> bool {
    let path = std::path::Path::new(path);
    volumes
        .iter()
        .filter(|(point, _)| path.starts_with(point))
        .max_by_key(|(point, _)| point.len())
        .is_some_and(|(_, fs)| NETWORK_FILESYSTEMS.contains(&fs.as_str()))
}

#[cfg(windows)]
fn on_network_mount(path: &str) -> bool {
    const DRIVE_REMOTE: u32 = 4;
    let bytes = path.as_bytes();
    if bytes.len() < 2 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
        return false;
    }
    let root = windows::core::HSTRING::from(format!("{}:\\", bytes[0] as char));
    // SAFETY: `root` is a NUL-terminated wide string that outlives the call.
    unsafe { windows::Win32::Storage::FileSystem::GetDriveTypeW(&root) == DRIVE_REMOTE }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn on_network_mount(_path: &str) -> bool {
    false
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Collection {
    pub id: i64,
    pub kind: String,
    pub name: String,
    pub path: Option<String>,
    pub url: Option<String>,
    pub username: Option<String>,
    pub last_synced_at: Option<i64>,
    pub auto_update: bool,
    pub auto_update_interval_mins: i64,
    pub enabled: bool,
    pub last_sync_duration_secs: Option<f64>,
    pub last_sync_error: Option<String>,
    /// A `jellyfin` collection's server: `"jellyfin"` or `"emby"`, once known
    /// (`collections.server_flavor`). `None` for other kinds.
    #[serde(default)]
    pub server_flavor: Option<String>,
    /// A `local` collection whose folder is on a network share right now
    /// (`is_on_network_volume`). Display only, never stored: the kind stays
    /// `local`, and an unmounted macOS share reads false.
    #[serde(default)]
    pub is_network: bool,
    /// A `local` collection on a network share: the share's address
    /// (`smb://alex@nas/other`), recorded while it was mounted so Vibo can
    /// ask macOS to mount it again (`connect_drive`). `collections.mount_source`.
    #[serde(default)]
    pub mount_source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollectionStats {
    pub collection_id: i64,
    pub track_count: i64,
    pub video_count: i64,
    pub total_size: i64,
    pub total_duration: f64,
}

#[derive(Debug, Clone)]
pub struct CollectionCredentials {
    pub url: String,
    pub username: String,
    pub password_token: String,
    pub salt: Option<String>,
    pub auth_method: String,
    /// Jellyfin collections only: "jellyfin" / "emby" once known
    /// (`jellyfin::ServerFlavor`), else `None`.
    pub server_flavor: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScanProgress {
    pub folder: String,
    /// The collection's own name, so every surface can say *what* is being
    /// scanned — an auto-update scan has no UI-side record of it.
    pub collection_name: String,
    /// What kind of scan this is: shown next to the name.
    pub mode: ScanMode,
    /// Files processed — or, while `counting`, media files found so far.
    pub scanned: u64,
    /// 0 while `counting` (not known yet).
    pub total: u64,
    pub collection_id: i64,
    /// The scan's first pass (walking the folder to count its files) rather
    /// than the scan itself.
    pub counting: bool,
    /// Folders walked so far by the counting pass (0 afterwards).
    pub folders: u64,
}

/// Why a local collection is being scanned. Serialized lowercase — the
/// frontend's `ScanMode` union (`utils/resyncProgress.ts`) mirrors it.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ScanMode {
    /// A just-added collection's first scan.
    First,
    /// Re-read only files that changed since the last scan.
    Quick,
    /// Re-read every file's tags (`scan_folder`'s `force`).
    Full,
}

impl ScanProgress {
    pub fn from_step(
        folder: String,
        collection_name: String,
        mode: ScanMode,
        step: crate::scanner::ScanStep,
        collection_id: i64,
    ) -> Self {
        use crate::scanner::ScanStep;
        let (scanned, total, counting, folders) = match step {
            ScanStep::Counting { found, folders } => (found, 0, true, folders),
            ScanStep::Scanning { done, total } => (done, total, false, 0),
        };
        ScanProgress { folder, collection_name, mode, scanned, total, collection_id, counting, folders }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncProgress {
    pub collection: String,
    pub synced: u64,
    pub total: u64,
    pub collection_id: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub id: i64,
    pub history_track_id: i64,
    pub played_at: i64,
    pub display_title: String,
    pub display_artist: Option<String>,
    pub play_count: i64,
    // Resolved on read by matching display_title + display_artist against the
    // library (history itself stores no album). None when the play has no
    // matching library track. Powers album-cover lookup on the Home "Recently
    // played" shelf and the History view's rows.
    pub display_album: Option<String>,
    // The resolved album's OWN album artist, which is what album art is keyed
    // by (see CLAUDE.md -> "Album identity"): on a compilation the play's
    // display_artist is the performer and keys no album image. Rides along with
    // display_album and is None whenever that is.
    pub display_album_artist: Option<String>,
    // Scheme-prefixed path of the matched library copy (same match as
    // display_album), so a video play can show its own frame. None when the
    // play has no library track.
    pub display_path: Option<String>,
    // The same library copy's row id, length and format (`HistoryLibraryMatch`),
    // so the History view can play, highlight and drag a row without a
    // reconnect round-trip, and show its length. None for a ghost play.
    pub display_track_id: Option<i64>,
    pub display_duration_secs: Option<f64>,
    pub display_format: Option<String>,
    /// That copy's `media_type`, so a history row knows a video without its file.
    pub display_media_type: Option<String>,
}

/// A single play row, stripped to only what bulk listening-pattern aggregation
/// needs. Unlike `HistoryEntry`, this carries no album at all (not even the
/// batched resolution `get_history_recent` performs). Callers that need
/// album/duration resolve it client-side from an already-loaded library
/// snapshot. Paginated by keyset (`played_at`, `id`) so the whole history streams
/// without one giant query holding the DB lock. `id` is the play id (the keyset
/// cursor).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryPlayLite {
    pub id: i64,
    pub played_at: i64,
    pub display_title: String,
    pub display_artist: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryMostPlayed {
    pub history_track_id: i64,
    pub play_count: i64,
    pub display_title: String,
    pub display_artist: Option<String>,
    pub rank: i64,
    // Library-resolved album + its album artist, same contract as
    // HistoryEntry's pair above: history stores no album, and both are needed
    // to key an album cover. Always resolved (the lookup is O(rows) indexed
    // seeks), so every history track surface can render album art.
    pub display_album: Option<String>,
    pub display_album_artist: Option<String>,
    // Scheme-prefixed path of the matched library copy (same match as
    // display_album), so a video play can show its own frame. None when the
    // play has no library track.
    pub display_path: Option<String>,
    // Same contract as HistoryEntry's.
    pub display_track_id: Option<i64>,
    pub display_duration_secs: Option<f64>,
    pub display_format: Option<String>,
    pub display_media_type: Option<String>,
    /// Latest play inside the window the row was counted over (all time for
    /// the all-time lists).
    pub last_played_at: Option<i64>,
}

/// Lightweight liked-entity row read from the durable entity_likes table (the
/// "Liked Table"), used by the Home "Recently liked" / "Random liked" shelves
/// (tracks, artists, albums) and Liked-Track radio seeds. `name` is the entity's
/// display name (track/album title, or artist name). Captures non-library likes too.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LikedEntityInfo {
    pub name: String,
    pub artist_name: Option<String>,
    pub album_title: Option<String>,
    pub image_url: Option<String>,
    /// A track like's path: the library copy's own (`PATH_EXPR`) when the
    /// library has the song, else the `source` frozen into the like metadata
    /// at like-time (which may be a plugin scheme, a moved file, or missing —
    /// a Last.fm import names none). `None` for artist/album likes and
    /// path-less external tracks.
    pub path: Option<String>,
    /// The album's own album artist, from the library copy's album.
    pub album_artist_name: Option<String>,
    /// The library copy's row id, length and format — `None` when the library
    /// doesn't have the song (and always for artist/album likes).
    pub track_id: Option<i64>,
    pub duration_secs: Option<f64>,
    pub format: Option<String>,
    /// That copy's `media_type`.
    pub media_type: Option<String>,
}

/// One row of the durable `entity_likes` table, dumped verbatim for the
/// Export/Import likes feature (portable like/dislike transfer between machines
/// or profiles). Serialized as the file's `likes[]` entries. Because
/// `entity_key` is metadata-normalized and kind-scoped, a dumped row re-applies
/// cleanly to a differently-scanned library on import.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LikeExportRow {
    pub kind: String,
    pub entity_key: String,
    pub liked: i32,
    pub metadata: Option<String>,
    pub updated_at: i64,
}

/// One like, dislike or "no rating" another device made, as a plugin hands it
/// over (`api.library.applyLikes`), and one row of `api.library.listLikes`.
/// By name, like `entity_likes` itself: `artist_name` is a track's artist or
/// an album's album artist. `liked` is `1`, `-1` or (applying only) `0`;
/// `updated_at` is when the change was made, unix seconds.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedLike {
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub artist_name: Option<String>,
    pub liked: i32,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryArtistStats {
    pub history_artist_id: i64,
    pub play_count: i64,
    pub track_count: i64,
    pub display_name: String,
    pub rank: i64,
    /// Latest play inside the window the row was counted over.
    pub last_played_at: Option<i64>,
}

/// One History-view page request (`Database::history_*_page`).
#[derive(Debug, Default)]
pub struct HistoryPageQuery<'a> {
    /// Every whitespace-separated term must match the title or the artist.
    pub query: Option<&'a str>,
    /// Keep plays at or after this (unix secs); `None` = all time.
    pub since_ts: Option<i64>,
    /// Ignore plays after this: the moment the caller's first page was read,
    /// passed again for every later page, so a play recorded while the user
    /// scrolls can't shift the pages under them (offset paging would repeat a
    /// row). The all-time rankings read the denormalized counters and don't
    /// apply it; the frontend drops a repeated row for those.
    pub as_of: Option<i64>,
    /// The tab's own sort fields; unknown ones are ignored.
    pub sort: &'a [SortKey],
    pub offset: i64,
    /// `0` answers the total alone, for the badge of a tab not on screen.
    pub limit: i64,
}

/// One page of a History view tab plus how many rows the whole tab holds
/// (after the search filter), which the tab badge shows.
#[derive(Debug, Clone, Serialize)]
pub struct HistoryPage<T> {
    pub rows: Vec<T>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackPlayEntry {
    pub played_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackPlayStats {
    pub play_count: i64,
    pub first_played_at: Option<i64>,
    pub last_played_at: Option<i64>,
}

/// One side of a history rename — the name(s) a play record is filed under.
/// `title` is `None` when the whole artist is addressed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryName {
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// Outcome of `Database::rename_history` — what moved where, and whether the
/// target already existed (a merge) or was created (a plain rename).
/// API-facing (the control API returns it verbatim), hence camelCase.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRenameResult {
    /// "artist" (every track of the artist moved) or "track" (one track).
    pub mode: String,
    pub from: HistoryName,
    pub to: HistoryName,
    /// History tracks now filed under the new name (moved or merged).
    pub tracks_moved: i64,
    /// Plays now filed under the new name.
    pub plays_moved: i64,
    /// Tracks that collided with an existing track under the target name and
    /// had their plays folded into it.
    pub tracks_merged: i64,
    /// The target artist already existed in history before the call.
    pub artist_merged: bool,
    /// The source artist row was dropped because nothing is left under it.
    pub artist_removed: bool,
    /// Nothing was written — the call only reported what would happen.
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistEntry {
    pub url: String,
    pub title: String,
    pub artist_name: Option<String>,
    pub duration_secs: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistLoadResult {
    pub entries: Vec<PlaylistEntry>,
    pub playlist_name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeleteFailure {
    pub title: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteTracksResult {
    pub deleted_ids: Vec<i64>,
    pub deleted_paths: Vec<String>,
    pub failures: Vec<DeleteFailure>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Playlist {
    pub id: i64,
    pub name: String,
    pub source: Option<String>,
    pub saved_at: i64,
    pub image_path: Option<String>,
    pub track_count: i64,
    pub description: Option<String>,
    pub metadata: Option<String>,
    pub system_kind: Option<String>,
    /// Last incremental mutation (append/remove/reorder/meta/cover); None for
    /// playlists never edited since creation. `saved_at` stays creation time.
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistTrack {
    pub id: i64,
    pub playlist_id: i64,
    pub position: i64,
    pub title: String,
    pub artist_name: Option<String>,
    pub album_name: Option<String>,
    pub duration_secs: Option<f64>,
    pub source: Option<String>,
    pub image_path: Option<String>,
}

// --- Mixtape file format types ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MixtapeType {
    Custom,
    Album,
    BestOfArtist,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MixtapeImportMode {
    PlaylistAndFiles,
    PlaylistOnly,
    FilesOnly,
}

/// The shared "bundle" manifest: one schema for mixtape (`.mixtape` ZIP), the
/// live-queue snapshot (`main_playlist.rs`), and — wire-compatibly — published
/// music sources (`manifest_sync` reads this shape via aliases). See
/// `SHAREABLE-BUNDLES-PLAN.md` (Option C).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleManifest {
    pub version: u32,
    pub title: String,
    #[serde(rename = "type")]
    pub mixtape_type: MixtapeType,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub metadata: HashMap<String, String>,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    pub tracks: Vec<BundleTrack>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleTrack {
    pub title: String,
    pub artist: String,
    /// ALBUMARTIST when known. Optional + defaulted so manifests written
    /// before the field existed keep deserializing (restore falls back to
    /// `artist` frontend-side).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<f64>,
    /// The track's audio reference: a relative in-archive/hosted path or an
    /// absolute URL. `src` is the forward name (shared with published sources);
    /// `file` is kept as the serialized name for the existing mixtape/live-queue
    /// wire format, with `src` accepted as an alias.
    #[serde(default, alias = "src", skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    /// The entry's own artwork reference (an http(s) URL, or a local path a
    /// plugin supplied) — NOT the on-disk thumb, which `thumb` never carries
    /// for the live queue either (Rust names that file from `file`).
    ///
    /// Persisted so a **path-less** entry keeps its art across a restart. Such
    /// an entry can have no thumb cached: the thumb filename is derived from
    /// the file URI, so with no URI there is no key to write one under. Library
    /// tracks carry no `image_url` at all (their art comes from the entity
    /// cache), so this is empty for them and changes nothing.
    ///
    /// A stale value is safe: `QueueItemThumb` records failed sources and falls
    /// through to the next candidate, then the placeholder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_url: Option<String>,
    /// `"audio"` / `"video"` when the entry knows — what it is, apart from its
    /// container (`format`). Optional so older manifests read unchanged; the
    /// frontend then falls back to the format and the path.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    /// A live stream (an internet radio station) rather than a song, so a
    /// restored queue still reconnects it. Absent means no.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_live: Option<bool>,
    /// The web page behind the entry — a live station's website — when the
    /// plugin that queued it named one (`QueueTrack.page_url`, issue #181).
    /// Queue-only like `image_url`: a mixtape export never sets it. The
    /// frontend checks it is http(s) again on restore (`cleanPageUrl`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    // No `file_size`: the queue row looks the size up (`queue_entry_file_size`)
    // rather than trusting a copy. Manifests written while the field existed
    // still carry it; serde ignores it.
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixtapePreview {
    pub manifest: BundleManifest,
    pub cover_temp_path: Option<String>,
    pub file_size: u64,
    pub total_duration_secs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixtapeExportProgress {
    pub current_track: u32,
    pub total_tracks: u32,
    pub phase: String,
    pub track_title: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixtapeTrackMeta {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_secs: Option<f64>,
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixtapePlaylistExportOptions {
    pub title: String,
    pub mixtape_type: MixtapeType,
    pub metadata: HashMap<String, String>,
    pub created_by: Option<String>,
    pub cover_image_path: Option<String>,
    pub include_thumbs: bool,
    pub tracks: Vec<MixtapeTrackMeta>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixtapeExportTrackInput {
    #[allow(dead_code)]
    pub id: Option<i64>,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_secs: Option<f64>,
    pub path: Option<String>,
    pub image_url: Option<String>,
    /// A live stream: never downloaded, since it has no end.
    #[serde(default)]
    pub is_live: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixtapeFullExportOptions {
    pub title: String,
    pub mixtape_type: MixtapeType,
    pub metadata: HashMap<String, String>,
    pub created_by: Option<String>,
    pub cover_image_path: Option<String>,
    pub include_thumbs: bool,
    pub tracks: Vec<MixtapeExportTrackInput>,
    pub format: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixtapeImportProgress {
    pub current_track: u32,
    pub total_tracks: u32,
    pub track_title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    #[serde(default)]
    pub min_app_version: Option<String>,
    pub file: String,
    #[serde(default)]
    pub changelog: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionUpdate {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub current_version: String,
    pub latest_version: String,
    pub changelog: String,
    pub download_url: String,
    pub status: String,
    pub min_app_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MainPlaylistState {
    pub queue_index: i32,
    // "normal" | "repeat-all" | "repeat-one"; anything else reads as "normal" (frontend).
    pub queue_mode: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MainPlaylistReadResult {
    pub manifest: Option<BundleManifest>,
    pub state: Option<MainPlaylistState>,
    /// `(track file URI, on-disk thumb filename)` for every queued track whose
    /// cached thumbnail already exists on disk. Seeded into the frontend
    /// `thumbInfo` map at restore so queue rows paint cached art on the first
    /// render — replaces the old post-restore `touch_thumbs` round-trip. Empty
    /// when there is no manifest or no cached thumbs.
    pub thumbs: Vec<(String, String)>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSource {
    /// Local filesystem path to copy from.
    pub path: Option<String>,
    /// Remote URL to download from.
    pub url: Option<String>,
}

/// Why `media_import` chose the collection it did — shown to the user as
/// "next to Mezzanine", "next to your Aphex Twin tracks", etc.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportPlacement {
    /// The caller named it.
    Given,
    /// The collection already holding most of the album.
    Album,
    /// The collection already holding most of the artist.
    Artist,
    /// The caller's (or the app's) default.
    Default,
    /// The only local collection there is.
    Only,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The wire strings the frontend's `ScanMode` union matches on.
    #[test]
    fn test_scan_mode_serializes_lowercase() {
        let p = ScanProgress::from_step(
            "/m".into(),
            "Music".into(),
            ScanMode::Full,
            crate::scanner::ScanStep::Counting { found: 3, folders: 2 },
            7,
        );
        let v = serde_json::to_value(&p).unwrap();
        assert_eq!(v["mode"], "full");
        assert_eq!(v["counting"], true);
        assert_eq!(v["folders"], 2);
        assert_eq!(serde_json::to_value(ScanMode::First).unwrap(), "first");
        assert_eq!(serde_json::to_value(ScanMode::Quick).unwrap(), "quick");
    }

    #[test]
    fn test_replaygain_extra_tags_json_from_numbers() {
        // OpenSubsonic-style numeric RG -> extra_tags JSON under the canonical keys.
        let json = replaygain_extra_tags_json(Some(-6.5), Some(0.97), Some(-7.0), Some(0.99))
            .expect("should build");
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["REPLAYGAIN_TRACK_GAIN"], "-6.5");
        assert_eq!(v["REPLAYGAIN_TRACK_PEAK"], "0.97");
        assert_eq!(v["REPLAYGAIN_ALBUM_GAIN"], "-7");
        assert_eq!(v["REPLAYGAIN_ALBUM_PEAK"], "0.99");
        // All-absent -> no JSON at all.
        assert!(replaygain_extra_tags_json(None, None, None, None).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_is_remote_mount_uses_the_deepest_volume() {
        let volumes = vec![
            ("/".to_string(), "apfs".to_string()),
            ("/Volumes/nas".to_string(), "smbfs".to_string()),
            ("/Volumes/usb".to_string(), "exfat".to_string()),
            ("/Volumes/ntfs".to_string(), "macfuse".to_string()),
        ];
        assert!(is_remote_mount("/Volumes/nas/Torrents", &volumes));
        assert!(is_remote_mount("/Volumes/nas", &volumes));
        assert!(!is_remote_mount("/Volumes/usb/Music", &volumes));
        assert!(!is_remote_mount("/Users/alex/Music", &volumes));
        // A plugged-in disk mounted through macFUSE is not a share.
        assert!(!is_remote_mount("/Volumes/ntfs/Music", &volumes));
        // A sibling that only shares the name's start is another folder.
        assert!(!is_remote_mount("/Volumes/nas-backup/Music", &volumes));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_mounted_volumes_reads_the_boot_volume_as_local() {
        assert!(mounted_volumes().iter().any(|(point, fs)| point == "/" && !fs.is_empty()));
        assert!(!is_on_network_volume("/Users"));
    }

    #[test]
    fn test_share_url_from_mount_table_entries() {
        assert_eq!(share_url_from("smbfs", "//alex@nas._smb._tcp.local/other").as_deref(), Some("smb://alex@nas._smb._tcp.local/other"));
        assert_eq!(share_url_from("smbfs", "//alex:secret@nas/other").as_deref(), Some("smb://alex@nas/other"));
        assert_eq!(share_url_from("smbfs", "//nas/other").as_deref(), Some("smb://nas/other"));
        assert_eq!(share_url_from("afpfs", "//alex@mac.local/Music").as_deref(), Some("afp://alex@mac.local/Music"));
        assert_eq!(share_url_from("nfs", "nas:/volume1/music").as_deref(), Some("nfs://nas/volume1/music"));
        assert_eq!(share_url_from("webdav", "https://dav.example/music"), None);
        assert_eq!(share_url_from("apfs", "/dev/disk3s1"), None);
        assert_eq!(share_url_from("smbfs", "//nas"), None);
    }

    #[test]
    fn test_share_url_for_uses_the_deepest_mount() {
        let volumes = vec![
            ("/".to_string(), "apfs".to_string(), "/dev/disk3s1".to_string()),
            ("/Volumes/other".to_string(), "smbfs".to_string(), "//alex@nas/other".to_string()),
        ];
        assert_eq!(share_url_for("/Volumes/other/Videos", &volumes).as_deref(), Some("smb://alex@nas/other"));
        assert_eq!(share_url_for("/Users/alex/Music", &volumes), None);
        assert_eq!(share_url_for("/Volumes/other-1/Videos", &volumes), None);
    }

    #[test]
    fn test_only_share_urls_are_mountable() {
        assert!(is_mountable_share_url("smb://alex@nas/other"));
        assert!(is_mountable_share_url("nfs://nas/volume1/music"));
        assert!(!is_mountable_share_url("https://example.com"));
        assert!(!is_mountable_share_url("file:///Applications/Calculator.app"));
        assert!(!is_mountable_share_url("smb://nas/other\n--args"));
        assert!(!is_mountable_share_url("smb://nas/my share"));
    }

    #[test]
    fn test_unc_paths_are_on_a_network_volume() {
        assert!(is_on_network_volume("\\\\server\\share\\Music"));
    }

    #[test]
    fn test_is_network_path() {
        // Windows UNC paths (backslash and forward-slash forms).
        assert!(is_network_path("\\\\server\\share\\song.mp3"));
        assert!(is_network_path("//server/share/song.mp3"));

        // Local Windows drive and POSIX absolute paths are NOT network shares.
        assert!(!is_network_path("C:\\Music\\song.mp3"));
        assert!(!is_network_path("/home/user/song.mp3"));

        // A `file:///foo` URI strips to a single-slash path — not a share.
        assert!(!is_network_path("/Users/alex/song.mp3"));

        // Relative / empty are not shares.
        assert!(!is_network_path("song.mp3"));
        assert!(!is_network_path(""));
    }
}

#[cfg(test)]
mod bundle_track_wire_tests {
    use super::*;

    /// `BundleTrack` is shared by the **live queue manifest** and **`.mixtape`
    /// export**, so a field added for the queue must not turn up in an exported
    /// mixtape. `image_url` is a machine-local or expiring reference that
    /// doesn't belong in a portable archive.
    ///
    /// Safe by construction (the mixtape constructors set it to `None`) plus
    /// `skip_serializing_if`, which is what this pins: `None` must serialize to
    /// *absent*, not `null`.
    #[test]
    fn queue_only_fields_are_absent_from_a_mixtape_track() {
        let exported = BundleTrack {
            title: "Roygbiv".into(),
            artist: "Boards of Canada".into(),
            album_artist: None,
            album: Some("Music Has the Right to Children".into()),
            duration_secs: Some(217.0),
            file: Some("tracks/01 Roygbiv.mp3".into()),
            thumb: None,
            format: None,
            image_url: None,
            media_type: None,
            is_live: None,
            page_url: None,
        };
        let json = serde_json::to_string(&exported).unwrap();
        assert!(!json.contains("image_url"), "leaked image_url: {json}");
        assert!(!json.contains("page_url"), "leaked page_url: {json}");
    }

    /// The live queue's own manifest does carry `image_url`, a manifest written
    /// before it existed must still deserialize (`serde(default)`), and one
    /// written while `file_size` was a field still parses — the field is gone,
    /// the stored value is ignored.
    #[test]
    fn queue_fields_round_trip_and_legacy_manifests_still_parse() {
        let queued = BundleTrack {
            title: "T".into(),
            artist: "A".into(),
            album_artist: None,
            album: None,
            duration_secs: None,
            file: None,
            thumb: None,
            format: None,
            image_url: Some("https://cdn.example/art.jpg".into()),
            media_type: None,
            is_live: Some(true),
            page_url: Some("https://www.offradio.gr/".into()),
        };
        let json = serde_json::to_string(&queued).unwrap();
        let back: BundleTrack = serde_json::from_str(&json).unwrap();
        assert_eq!(back.image_url.as_deref(), Some("https://cdn.example/art.jpg"));
        assert_eq!(back.is_live, Some(true));
        assert_eq!(back.page_url.as_deref(), Some("https://www.offradio.gr/"));

        let legacy: BundleTrack =
            serde_json::from_str(r#"{"title":"T","artist":"A"}"#).unwrap();
        assert_eq!(legacy.image_url, None);
        assert_eq!(legacy.page_url, None);

        let with_old_size: BundleTrack =
            serde_json::from_str(r#"{"title":"T","artist":"A","file_size":5242880}"#).unwrap();
        assert_eq!(with_old_size.title, "T");
    }
}
