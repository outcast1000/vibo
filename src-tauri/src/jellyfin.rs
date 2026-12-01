//! Jellyfin media-server client and collection sync — the `jellyfin`
//! collection kind, a peer of Subsonic (`subsonic.rs` + `sync.rs`).
//!
//! Jellyfin does not speak the Subsonic API, so it gets its own client. The
//! shape mirrors Subsonic's on purpose: tracks store the remote item id as
//! `tracks.path`, `PATH_EXPR` turns that into `jellyfin://{host}/{id}`, and the
//! stream / download / cover paths resolve it through the collection row.
//!
//! **Credentials.** Signing in (`authenticate`) trades the password for an
//! access token, which is all that is stored: the collection row's
//! `password_token` holds the token, `salt` the Jellyfin user id (item queries
//! are per user) and `auth_method` is `"jellyfin"`. The password itself is
//! never persisted.
//!
//! **Authorization, in the form Jellyfin 12 still accepts.** API calls send
//! `Authorization: MediaBrowser Token="…"`. The legacy forms — the
//! `X-Emby-Token` header and the `api_key` query parameter — were deprecated in
//! 10.11 and refused by default from 12.0. mpv and the image worker fetch plain
//! URLs and cannot set a header, so those carry the token as the `ApiKey` query
//! parameter, the non-legacy spelling. **Those URLs carry the credential**:
//! never log one (`without_url` on reqwest errors).
//!
//! **Emby.** The same client serves Emby, which Jellyfin forked from: the API
//! and the `Authorization` header are shared, but Emby answers a URL's
//! `ApiKey` with 401 and knows only `api_key`. Which one a URL uses is decided
//! per server by `ServerFlavor` — the public `/System/Info/Public` (no
//! credential) names Jellyfin in `ProductName`; Emby's carries none.

use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::db::Database;
use crate::placeholder_names::{real_album_title, real_artist_name};

const CLIENT_NAME: &str = "Viboplr";
const DEVICE_NAME: &str = "Viboplr";
/// Stored in `collections.auth_method` for a Jellyfin collection.
pub const AUTH_METHOD: &str = "jellyfin";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Generous: a big library's item page from a slow NAS can take a while, and a
/// sync that times out mid-way is worse than a slow one.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// A playback report is fire-and-forget from the player's side; one that
/// can't land in this long is dropped rather than queued behind the next.
const PLAYSTATE_TIMEOUT: Duration = Duration::from_secs(10);
/// Items per page. Jellyfin answers 500 audio items with full fields in well
/// under a second on a modest server; larger pages only add memory.
const PAGE_SIZE: u32 = 500;
/// Fields beyond the defaults that the sync reads.
/// `People` is deliberately not here: a film's credits run to hundreds, so a
/// page of movies would grow many-fold and risk the request timeout. A film's
/// participants are asked for afterwards, in small batches, for films only
/// (`film_participants`).
const ITEM_FIELDS: &str = "Genres,DateCreated,MediaSources,ParentId";
/// Ids per participants lookup — each item still carries its whole credits list.
const CREDIT_BATCH: usize = 25;
/// Billed actors a film is tagged with; the rest of the cast is on its page.
const FILM_CAST_TAGS: usize = 10;
/// What the track page's Jellyfin sections read (`item_info`).
const INFO_FIELDS: &str = "Overview,Taglines,People,Studios,ProviderIds,PremiereDate,OfficialRating,CommunityRating,CriticRating";
/// Cast and crew kept for a page — a film's full credits run to hundreds.
const INFO_MAX_PEOPLE: usize = 30;
/// What the sync mirrors: songs, and the video Jellyfin holds — music videos,
/// movies and home videos (`Video`). TV episodes are left out: a series
/// library would bury the music in hundreds of episodes.
const ITEM_TYPES: &str = "Audio,MusicVideo,Movie,Video";

/// One blocking client for every Jellyfin call (see `subsonic::http` for why it
/// is built lazily and never dropped).
fn http() -> Result<&'static reqwest::blocking::Client, JellyfinError> {
    static CLIENT: OnceLock<Result<reqwest::blocking::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .connect_timeout(CONNECT_TIMEOUT)
                .timeout(REQUEST_TIMEOUT)
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|e| JellyfinError(format!("HTTP client error: {}", e)))
}

/// Which server is behind a URL — decides the query parameter a tokened URL
/// (stream, image, transcode) carries. Everything else is the same API.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServerFlavor {
    Jellyfin,
    Emby,
}

impl ServerFlavor {
    /// The query parameter this server reads the token from. Jellyfin 12
    /// refuses the legacy `api_key`; Emby refuses `ApiKey` (401).
    fn token_param(self) -> &'static str {
        match self {
            ServerFlavor::Jellyfin => "ApiKey",
            ServerFlavor::Emby => "api_key",
        }
    }
}

/// The flavor a `/System/Info/Public` answer describes, or `None` when the
/// answer isn't one (not that server's JSON at all). Jellyfin has named itself
/// in `ProductName` ("Jellyfin Server") since 10.x; Emby 4.x sends no
/// `ProductName` — and any product name that isn't Jellyfin's is Emby's.
fn flavor_from_public_info(json: &Value) -> Option<ServerFlavor> {
    if !json.is_object() || json.get("Id").is_none() {
        return None;
    }
    Some(match json["ProductName"].as_str() {
        Some(p) if p.to_ascii_lowercase().contains("jellyfin") => ServerFlavor::Jellyfin,
        _ => ServerFlavor::Emby,
    })
}

impl ServerFlavor {
    /// How it is saved in `collections.server_flavor`.
    pub fn as_str(self) -> &'static str {
        match self {
            ServerFlavor::Jellyfin => "jellyfin",
            ServerFlavor::Emby => "emby",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "jellyfin" => Some(ServerFlavor::Jellyfin),
            "emby" => Some(ServerFlavor::Emby),
            _ => None,
        }
    }
}

/// How long the public-info probe may take.
const FLAVOR_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
/// A failed probe (server down) is not retried for this long, so a dead server
/// doesn't put a probe in front of every image request.
const FLAVOR_RETRY_AFTER: Duration = Duration::from_secs(60);

/// What this run knows about a server, by base URL.
enum FlavorEntry {
    Known(ServerFlavor),
    /// A probe is running; other callers wait for it (`FlavorCache::ready`).
    Probing,
    Failed(Instant),
}

struct FlavorCache {
    map: Mutex<HashMap<String, FlavorEntry>>,
    ready: Condvar,
}

fn flavor_cache() -> &'static FlavorCache {
    static CACHE: OnceLock<FlavorCache> = OnceLock::new();
    CACHE.get_or_init(|| FlavorCache { map: Mutex::new(HashMap::new()), ready: Condvar::new() })
}

fn lock_flavors() -> std::sync::MutexGuard<'static, HashMap<String, FlavorEntry>> {
    flavor_cache().map.lock().unwrap_or_else(|e| e.into_inner())
}

/// What this run has learnt about `base_url` from a probe, if anything.
fn known_flavor(base_url: &str) -> Option<ServerFlavor> {
    match lock_flavors().get(base_url) {
        Some(FlavorEntry::Known(f)) => Some(*f),
        _ => None,
    }
}

#[cfg(test)]
fn remember_flavor(base_url: &str, flavor: ServerFlavor) {
    lock_flavors().insert(base_url.to_string(), FlavorEntry::Known(flavor));
}

/// Record a probe's answer and wake whoever waits on it. A failed probe never
/// replaces what an earlier one learnt.
fn record_probe(base_url: &str, answer: Option<ServerFlavor>) {
    let mut map = lock_flavors();
    match answer {
        Some(f) => {
            map.insert(base_url.to_string(), FlavorEntry::Known(f));
        }
        None => {
            if !matches!(map.get(base_url), Some(FlavorEntry::Known(_))) {
                map.insert(base_url.to_string(), FlavorEntry::Failed(Instant::now()));
            }
        }
    }
    flavor_cache().ready.notify_all();
}

/// The flavor of the server at `base_url` as far as this run can tell:
/// learnt, else probed — **one probe at a time per server**; a caller arriving
/// while one runs waits for its answer. `None` when the probe failed (or one
/// failed under `FLAVOR_RETRY_AFTER` ago): the caller then falls back to what
/// was saved, else to Jellyfin.
fn probe_once(base_url: &str) -> Option<ServerFlavor> {
    let deadline = Instant::now() + FLAVOR_PROBE_TIMEOUT + Duration::from_secs(1);
    let mut map = lock_flavors();
    loop {
        match map.get(base_url) {
            Some(FlavorEntry::Known(f)) => return Some(*f),
            Some(FlavorEntry::Failed(at)) if at.elapsed() < FLAVOR_RETRY_AFTER => return None,
            Some(FlavorEntry::Probing) => {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return None;
                }
                map = flavor_cache().ready.wait_timeout(map, left).unwrap_or_else(|e| e.into_inner()).0;
            }
            _ => break,
        }
    }
    map.insert(base_url.to_string(), FlavorEntry::Probing);
    drop(map);
    let answer = probe_flavor(base_url);
    record_probe(base_url, answer);
    answer
}

/// Ask the server now, whatever this run already knows — a sign-in or a sync
/// has just reached it, and the server behind a URL can change.
fn refresh_flavor(base_url: &str) -> Option<ServerFlavor> {
    let answer = probe_flavor(base_url);
    record_probe(base_url, answer);
    answer
}

/// Tests never touch the network: a probe answers what the test scripted for
/// that URL (`script_probe`, consumed in order), else fails.
#[cfg(test)]
static SCRIPTED_PROBES: Mutex<Vec<(String, Option<ServerFlavor>, Duration)>> = Mutex::new(Vec::new());

#[cfg(test)]
fn script_probe(base_url: &str, answer: Option<ServerFlavor>, takes: Duration) {
    SCRIPTED_PROBES.lock().unwrap().push((base_url.to_string(), answer, takes));
}

#[cfg(test)]
fn probe_flavor(base_url: &str) -> Option<ServerFlavor> {
    let (answer, takes) = {
        let mut scripted = SCRIPTED_PROBES.lock().unwrap();
        let i = scripted.iter().position(|(u, _, _)| u == base_url)?;
        let (_, answer, takes) = scripted.remove(i);
        (answer, takes)
    };
    std::thread::sleep(takes);
    answer
}

#[cfg(not(test))]
fn probe_flavor(base_url: &str) -> Option<ServerFlavor> {
    let start = Instant::now();
    let resp = http()
        .ok()?
        .get(format!("{}/System/Info/Public", base_url))
        .header(reqwest::header::ACCEPT, "application/json")
        .timeout(FLAVOR_PROBE_TIMEOUT)
        .send();
    let resp = match resp {
        Ok(r) => r,
        Err(e) => {
            log::warn!("jellyfin: server type probe failed: {}", crate::error_chain::err_chain(&e.without_url()));
            return None;
        }
    };
    let status = resp.status();
    let flavor = if status.is_success() {
        resp.json::<Value>().ok().as_ref().and_then(flavor_from_public_info)
    } else {
        None
    };
    log::info!(
        "HTTP GET jellyfin/System/Info/Public -> {} ({:.0}ms): {:?}",
        status,
        start.elapsed().as_secs_f64() * 1000.0,
        flavor
    );
    flavor
}

#[derive(Debug)]
pub struct JellyfinError(pub String);

impl fmt::Display for JellyfinError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for JellyfinError {}

/// A per-sign-in device id. Jellyfin keys sessions by device id, and a second
/// sign-in under the same id signs the first out — so two Vibo installs (or two
/// collections on one server) must never share one. Random per sign-in; it is
/// not needed again once the token exists.
fn new_device_id() -> String {
    let mut buf = [0u8; 16];
    if getrandom::fill(&mut buf).is_err() {
        // A clock-derived fallback is still unique enough for a device id.
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        buf.copy_from_slice(&nanos.to_le_bytes());
    }
    let hex: String = buf.iter().map(|b| format!("{:02x}", b)).collect();
    format!("viboplr-{}", hex)
}

/// The `Authorization` header Jellyfin reads. Header values are quoted, so a
/// `"` in a value would end it early — none of ours can contain one.
fn auth_header(token: Option<&str>, device_id: Option<&str>) -> String {
    let mut h = format!(
        "MediaBrowser Client=\"{}\", Device=\"{}\", Version=\"{}\"",
        CLIENT_NAME,
        DEVICE_NAME,
        env!("CARGO_PKG_VERSION")
    );
    if let Some(d) = device_id {
        h.push_str(&format!(", DeviceId=\"{}\"", d));
    }
    if let Some(t) = token {
        h.push_str(&format!(", Token=\"{}\"", t));
    }
    h
}

/// A Jellyfin answer that isn't a success, as a sentence a user can act on.
fn status_error(status: reqwest::StatusCode, body: &str) -> JellyfinError {
    match status.as_u16() {
        401 => JellyfinError("Jellyfin refused the sign-in (wrong username or password, or the session was revoked)".into()),
        403 => JellyfinError("Jellyfin refused the request: this user isn't allowed to do that".into()),
        404 => JellyfinError("Not found on this server — is the URL a Jellyfin server?".into()),
        _ => JellyfinError(format!("HTTP {}: {}", status, body_excerpt(&body, 200))),
    }
}

/// One `/Items` page (see `JellyfinClient::get_tracks_page`).
pub struct TracksPage {
    pub tracks: Vec<JellyfinTrack>,
    /// Items on the page, id-less ones included.
    pub item_count: u64,
    pub total: Option<u64>,
}

pub struct JellyfinClient {
    base_url: String,
    token: String,
    user_id: String,
    /// The server type saved on the collection (`collections.server_flavor`),
    /// when known — what `flavor` answers without a probe.
    saved_flavor: Option<ServerFlavor>,
}

/// One audio item from `/Items`, reduced to what the sync stores.
#[derive(Debug, Clone, PartialEq)]
pub struct JellyfinTrack {
    pub id: String,
    /// A video item (movie, music video, home video) rather than a song.
    /// Decides the stored container — the app tells video from audio by
    /// `tracks.format` — and so the stream endpoint (`/Videos/` vs `/Audio/`).
    pub is_video: bool,
    /// A film — Jellyfin's `Movie` or `Video` (home video), not a music video.
    /// Films are kept out of the library's artists and albums: the music
    /// model has no place for a director or a studio, and filing one there
    /// put "Warner Bros." among the artists. Their people become tags
    /// (`film_participants`) instead.
    pub is_film: bool,
    pub title: String,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track_number: Option<i32>,
    pub duration_secs: Option<f64>,
    pub year: Option<i32>,
    pub genres: Vec<String>,
    pub created: Option<i64>,
    pub container: Option<String>,
    pub size: Option<i64>,
    /// Jellyfin's own loudness normalization (10.9+, dB), shown as the track's
    /// ReplayGain on the Details tab — display only, like Subsonic's.
    pub normalization_gain: Option<f64>,
}

fn str_field(v: &Value, key: &str) -> Option<String> {
    v[key]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// The container to store as an audio item's `tracks.format`. Jellyfin reports
/// ffprobe's format list for some files — an M4A is `"mov,mp4,m4a,3gp,3g2,mj2"`
/// — and the first entry, `mov`, is a video extension: stored as-is, every
/// AAC song would count as a video (media filters, stats, radio) and download
/// as `.mov`. So the first entry that isn't a video container wins, and a list
/// of nothing but MP4-family names is an M4A.
pub(crate) fn audio_container(raw: &str) -> Option<String> {
    let entries: Vec<String> = raw
        .split(',')
        .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|e| !e.is_empty())
        .collect();
    if let Some(audio) = entries.iter().find(|e| !crate::scanner::VIDEO_EXTENSIONS.contains(&e.as_str())) {
        return Some(audio.clone());
    }
    if entries.iter().any(|e| e == "mp4" || e == "mov") {
        return Some("m4a".to_string());
    }
    entries.into_iter().next()
}

/// The container to store as a video item's `tracks.format` — its real one,
/// as a file extension, or `None` when Jellyfin names none. ffprobe's names
/// are mapped to extensions (`matroska` → `mkv`, `mpegts` → `ts`, `mpeg` →
/// `mpg`; in its MP4 list "mov,mp4,m4a,…" `mp4` is the truer name); a
/// container the scanner doesn't list is kept as named, since it is still the
/// file's (it names a download). It never decides that the item is a video —
/// the item's type does (`tracks.media_type`) — so nothing is guessed.
pub(crate) fn video_container(raw: Option<&str>) -> Option<String> {
    let entries: Vec<String> = raw
        .unwrap_or("")
        .split(',')
        .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
        .map(|e| match e.as_str() {
            "matroska" => "mkv".to_string(),
            "mpegts" => "ts".to_string(),
            "mpeg" => "mpg".to_string(),
            _ => e,
        })
        .filter(|e| !e.is_empty())
        .collect();
    if entries.iter().any(|e| e == "mp4") {
        return Some("mp4".to_string());
    }
    let looks_like_an_extension = |e: &String| (2..=5).contains(&e.len()) && e.chars().all(|c| c.is_ascii_alphanumeric());
    entries
        .iter()
        .find(|e| crate::scanner::VIDEO_EXTENSIONS.contains(&e.as_str()))
        .or_else(|| entries.iter().find(|e| looks_like_an_extension(e)))
        .cloned()
}

/// The `tracks.media_type` a Jellyfin item is stored with.
pub(crate) fn media_type_of(track: &JellyfinTrack) -> &'static str {
    if track.is_video { "video" } else { "audio" }
}

/// A track's first artist that isn't a placeholder ("Unknown Artist").
fn first_real_artist(t: &JellyfinTrack) -> Option<&str> {
    t.artists.iter().find_map(|a| real_artist_name(Some(a)))
}

/// The people a film is tagged with, in this order: its directors, its
/// writers, then the first `FILM_CAST_TAGS` actors by billing. Each name once
/// (folded); crew of other kinds (producers, composers…) only on its page.
pub(crate) fn participants_of(v: &Value) -> Vec<String> {
    let people = v["People"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let of_kind = |kind: &'static str| {
        people
            .iter()
            .filter(move |p| p["Type"].as_str() == Some(kind))
            .filter_map(|p| str_field(p, "Name"))
    };
    let mut out: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for name in of_kind("Director").chain(of_kind("Writer")).chain(of_kind("Actor").take(FILM_CAST_TAGS)) {
        if seen.insert(crate::media_server::fold_name(&name)) {
            out.push(name);
        }
    }
    out
}

/// One person in a video's credits, for the track page's Cast & Crew.
#[derive(Debug, Clone, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ItemPerson {
    pub name: String,
    /// The character for an actor, else empty.
    pub role: String,
    /// Jellyfin's credit kind: `Actor`, `Director`, `Writer`, `Producer`, …
    pub kind: String,
}

/// What a Jellyfin item says about itself beyond the synced row — the track
/// page's Plot / Cast & Crew / Film details sections and its title line.
#[derive(Debug, Clone, serde::Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ItemInfo {
    pub overview: Option<String>,
    pub tagline: Option<String>,
    pub people: Vec<ItemPerson>,
    pub studios: Vec<String>,
    pub community_rating: Option<f64>,
    pub critic_rating: Option<f64>,
    pub official_rating: Option<String>,
    /// `YYYY-MM-DD`.
    pub premiere_date: Option<String>,
    pub imdb_id: Option<String>,
    pub tmdb_id: Option<String>,
}

/// Read `ItemInfo` off an `/Items` entry fetched with `INFO_FIELDS`.
pub(crate) fn parse_item_info(v: &Value) -> ItemInfo {
    let people = v["People"]
        .as_array()
        .map(|p| {
            p.iter()
                .filter_map(|x| {
                    Some(ItemPerson {
                        name: str_field(x, "Name")?,
                        role: str_field(x, "Role").unwrap_or_default(),
                        kind: str_field(x, "Type").unwrap_or_default(),
                    })
                })
                .take(INFO_MAX_PEOPLE)
                .collect()
        })
        .unwrap_or_default();
    let ids = &v["ProviderIds"];
    ItemInfo {
        overview: str_field(v, "Overview"),
        tagline: v["Taglines"].as_array().and_then(|t| t.first()).and_then(|t| t.as_str()).map(str::trim)
            .filter(|t| !t.is_empty()).map(str::to_string),
        people,
        studios: v["Studios"]
            .as_array()
            .map(|s| s.iter().filter_map(|x| str_field(x, "Name")).collect())
            .unwrap_or_default(),
        community_rating: v["CommunityRating"].as_f64().filter(|r| *r > 0.0),
        critic_rating: v["CriticRating"].as_f64().filter(|r| *r > 0.0),
        official_rating: str_field(v, "OfficialRating"),
        premiere_date: str_field(v, "PremiereDate").map(|d| d.chars().take(10).collect()),
        imdb_id: str_field(ids, "Imdb"),
        tmdb_id: str_field(ids, "Tmdb"),
    }
}

/// At most `max` bytes of `body`, cut on a character boundary — for quoting a
/// server's answer in an error (a byte slice panics inside a multi-byte char).
fn body_excerpt(body: &str, max: usize) -> &str {
    let mut end = body.len().min(max);
    while !body.is_char_boundary(end) {
        end -= 1;
    }
    &body[..end]
}

/// Parse one `/Items` entry. `None` for an entry without an id — nothing could
/// play it.
pub(crate) fn parse_track(v: &Value) -> Option<JellyfinTrack> {
    let id = str_field(v, "Id")?;
    let media = &v["MediaSources"][0];
    let raw_container = str_field(v, "Container").or_else(|| str_field(media, "Container"));
    let is_video = str_field(v, "Type").is_some_and(|t| t != "Audio")
        || str_field(v, "MediaType").as_deref() == Some("Video");
    let container = if is_video {
        video_container(raw_container.as_deref())
    } else {
        raw_container.as_deref().and_then(audio_container)
    };
    let is_film = matches!(str_field(v, "Type").as_deref(), Some("Movie") | Some("Video"));
    Some(JellyfinTrack {
        is_video,
        is_film,
        title: str_field(v, "Name").unwrap_or_else(|| "Unknown".to_string()),
        artists: v["Artists"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
        album: str_field(v, "Album"),
        album_artist: str_field(v, "AlbumArtist"),
        track_number: v["IndexNumber"].as_i64().map(|n| n as i32),
        // RunTimeTicks are 100 ns units.
        duration_secs: v["RunTimeTicks"].as_i64().filter(|t| *t > 0).map(|t| t as f64 / 10_000_000.0),
        year: v["ProductionYear"].as_i64().map(|y| y as i32),
        genres: v["Genres"]
            .as_array()
            .map(|a| a.iter().filter_map(|x| x.as_str()).map(str::to_string).collect())
            .unwrap_or_default(),
        created: crate::subsonic::parse_created(&v["DateCreated"]),
        container,
        size: media["Size"].as_i64().filter(|s| *s > 0),
        normalization_gain: v["NormalizationGain"].as_f64(),
        id,
    })
}

/// Which image answers "the cover for this song": the album's when Jellyfin
/// has one (`AlbumPrimaryImageTag`), else the song's own (`ImageTags.Primary`,
/// embedded art). `None` = Jellyfin has no image for it, so the chain moves on
/// — Jellyfin answers a missing image with 404, never a placeholder.
pub(crate) fn cover_item(v: &Value) -> Option<(String, String)> {
    if let (Some(album_id), Some(tag)) = (str_field(v, "AlbumId"), str_field(v, "AlbumPrimaryImageTag")) {
        return Some((album_id, tag));
    }
    let id = str_field(v, "Id")?;
    let tag = str_field(&v["ImageTags"], "Primary")?;
    Some((id, tag))
}

/// A video's trickplay set (Jellyfin 10.9+): seek thumbnails the server cut,
/// packed `cols` × `rows` per sheet, one every `interval_ms`.
#[derive(Debug, Clone, PartialEq)]
pub struct Trickplay {
    pub media_source_id: String,
    /// The width key Jellyfin serves the set under (`/Trickplay/{width}/…`).
    pub width: u32,
    pub thumb_w: u32,
    pub thumb_h: u32,
    pub cols: u32,
    pub rows: u32,
    pub count: u32,
    pub interval_ms: u64,
}

/// The widest trickplay set no wider than `TRICKPLAY_MAX_WIDTH` (the bubble
/// shows a 240px tile; the filmstrip much less), else the narrowest. `item` is
/// an `/Items` entry fetched with `Fields=Trickplay`, whose shape is
/// `{ "<mediaSourceId>": { "<width>": { Width, Height, TileWidth, TileHeight,
/// ThumbnailCount, Interval } } }`. `None` when the server made none.
pub(crate) fn pick_trickplay(item: &Value) -> Option<Trickplay> {
    let sources = item["Trickplay"].as_object()?;
    let item_id = str_field(item, "Id");
    // The item's own media source first (a movie with versions has several).
    let (msid, widths) = sources
        .iter()
        .find(|(k, _)| Some(k.as_str()) == item_id.as_deref())
        .or_else(|| sources.iter().next())?;
    let mut sets: Vec<Trickplay> = widths
        .as_object()?
        .iter()
        .filter_map(|(w, info)| {
            let num = |k: &str| info[k].as_u64().filter(|n| *n > 0);
            Some(Trickplay {
                media_source_id: msid.clone(),
                width: w.parse().ok()?,
                thumb_w: num("Width")? as u32,
                thumb_h: num("Height")? as u32,
                cols: num("TileWidth")? as u32,
                rows: num("TileHeight")? as u32,
                count: num("ThumbnailCount")? as u32,
                interval_ms: num("Interval")?,
            })
        })
        .collect();
    sets.sort_by_key(|t| t.width);
    sets.iter().rev().find(|t| t.width <= TRICKPLAY_MAX_WIDTH).or(sets.first()).cloned()
}

const TRICKPLAY_MAX_WIDTH: u32 = 480;

impl Trickplay {
    /// Where the thumbnail nearest `secs` sits: (sheet index, x, y) in pixels.
    pub fn locate(&self, secs: f64) -> (u32, u32, u32) {
        let idx = ((secs.max(0.0) * 1000.0) / self.interval_ms as f64).round() as u64;
        let idx = idx.min(self.count.saturating_sub(1) as u64) as u32;
        let per_sheet = (self.cols * self.rows).max(1);
        let within = idx % per_sheet;
        (idx / per_sheet, (within % self.cols) * self.thumb_w, (within / self.cols) * self.thumb_h)
    }
}

/// Which image stands in for a video's thumbnail, as (type, index): a
/// backdrop — a still from the film, no text — else the 16:9 thumb, else the
/// poster. `None` when the item has none of them.
pub(crate) fn artwork_choice(item: &Value) -> Option<(&'static str, u32)> {
    if item["BackdropImageTags"].as_array().is_some_and(|a| !a.is_empty()) {
        return Some(("Backdrop", 0));
    }
    if str_field(&item["ImageTags"], "Thumb").is_some() {
        return Some(("Thumb", 0));
    }
    if str_field(&item["ImageTags"], "Primary").is_some() {
        return Some(("Primary", 0));
    }
    None
}

impl JellyfinClient {
    /// Sign in with a username and password. Returns the client (holding the
    /// new access token) — the caller stores `token()` and `user_id()`.
    pub fn authenticate(url: &str, username: &str, password: &str) -> Result<Self, JellyfinError> {
        let base_url = url.trim_end_matches('/').to_string();
        let start = std::time::Instant::now();
        let resp = http()?
            .post(format!("{}/Users/AuthenticateByName", base_url))
            .header(reqwest::header::AUTHORIZATION, auth_header(None, Some(&new_device_id())))
            .json(&serde_json::json!({ "Username": username, "Pw": password }))
            .send()
            .map_err(|e| JellyfinError(format!("Couldn't reach the server: {}", crate::error_chain::err_chain(&e.without_url()))))?;
        let status = resp.status();
        log::info!(
            "HTTP POST jellyfin/Users/AuthenticateByName -> {} ({:.0}ms)",
            status,
            start.elapsed().as_secs_f64() * 1000.0
        );
        let body = resp
            .text()
            .map_err(|e| JellyfinError(format!("Failed to read response body: {}", e.without_url())))?;
        if !status.is_success() {
            return Err(status_error(status, &body));
        }
        let json: Value = serde_json::from_str(&body).map_err(|_| {
            JellyfinError("The server's answer isn't Jellyfin's — is the URL a Jellyfin server?".into())
        })?;
        let token = json["AccessToken"]
            .as_str()
            .filter(|t| !t.is_empty())
            .ok_or_else(|| JellyfinError("The server signed in but sent no access token".into()))?;
        let user_id = json["User"]["Id"]
            .as_str()
            .filter(|t| !t.is_empty())
            .ok_or_else(|| JellyfinError("The server signed in but sent no user id".into()))?;
        let client = Self { base_url, token: token.to_string(), user_id: user_id.to_string(), saved_flavor: None };
        // Ask what the server is now — it just answered, and a sign-in is the
        // moment it may have changed (Emby replaced by Jellyfin at one URL).
        // Overrides what this run knew; the caller saves `learnt_flavor`.
        refresh_flavor(&client.base_url);
        Ok(client)
    }

    /// A client from a stored token + user id, with no saved server type.
    /// No network here; see `flavor` for when a URL builder may probe.
    pub fn from_stored(url: &str, token: &str, user_id: &str) -> Self {
        Self {
            base_url: url.trim_end_matches('/').to_string(),
            token: token.to_string(),
            user_id: user_id.to_string(),
            saved_flavor: None,
        }
    }

    /// The collection's saved server type (`collections.server_flavor` text);
    /// unknown text counts as none.
    pub fn with_saved_flavor(mut self, saved: Option<&str>) -> Self {
        self.saved_flavor = saved.and_then(ServerFlavor::parse);
        self
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    /// Which server this is, cheapest answer first: what this run learnt from
    /// a probe (a sign-in or sync re-asks, so it is the freshest), then the
    /// type saved on the collection, and only when neither exists a probe —
    /// one per server at a time, up to `FLAVOR_PROBE_TIMEOUT`. A failed probe
    /// with nothing saved answers Jellyfin. **So a URL builder may block on
    /// the network** the first time a collection with no saved type is used;
    /// call it off the main thread and outside async code, like every other
    /// method here.
    pub fn flavor(&self) -> ServerFlavor {
        known_flavor(&self.base_url)
            .or(self.saved_flavor)
            .or_else(|| probe_once(&self.base_url))
            .unwrap_or(ServerFlavor::Jellyfin)
    }

    /// What a probe in this run found, to be saved on the collection
    /// (`remember_server_flavor`). `None` when no probe has answered.
    pub fn learnt_flavor(&self) -> Option<ServerFlavor> {
        known_flavor(&self.base_url)
    }

    /// Re-ask the server (sync start), whatever is known; `None` on failure.
    pub fn refresh_flavor(&self) -> Option<ServerFlavor> {
        refresh_flavor(&self.base_url)
    }

    /// `ApiKey=<token>` for Jellyfin, `api_key=<token>` for Emby — the query
    /// part every tokened URL ends with. **Carries the credential**, and goes
    /// through `flavor`, so every URL builder that uses it (`stream_url_for`,
    /// `transcode_url`, the cover / artist-image URLs, `get_image`) can block
    /// on one probe when the server type is unknown.
    fn token_query(&self) -> String {
        format!("{}={}", self.flavor().token_param(), urlencoding::encode(&self.token))
    }

    pub fn user_id(&self) -> &str {
        &self.user_id
    }

    /// GET `path` (no leading host) with the token header; `query` is appended
    /// as given (already encoded).
    fn get_json(&self, path: &str, query: &str) -> Result<Value, JellyfinError> {
        self.get_json_within(path, query, None)
    }

    /// `get_json` with a shorter request timeout than the client's 60s — for
    /// the image worker, which must not wait a minute on a dead server.
    fn get_json_within(&self, path: &str, query: &str, timeout: Option<Duration>) -> Result<Value, JellyfinError> {
        let url = if query.is_empty() {
            format!("{}{}", self.base_url, path)
        } else {
            format!("{}{}?{}", self.base_url, path, query)
        };
        let start = std::time::Instant::now();
        let mut req = http()?
            .get(&url)
            .header(reqwest::header::AUTHORIZATION, auth_header(Some(&self.token), None))
            .header(reqwest::header::ACCEPT, "application/json");
        if let Some(t) = timeout {
            req = req.timeout(t);
        }
        let resp = req
            .send()
            .map_err(|e| JellyfinError(format!("HTTP error: {}", crate::error_chain::err_chain(&e.without_url()))))?;
        let status = resp.status();
        log::info!("HTTP GET jellyfin{} -> {} ({:.0}ms)", path, status, start.elapsed().as_secs_f64() * 1000.0);
        let body = resp
            .text()
            .map_err(|e| JellyfinError(format!("Failed to read response body: {}", e.without_url())))?;
        if !status.is_success() {
            return Err(status_error(status, &body));
        }
        serde_json::from_str(&body).map_err(|e| {
            JellyfinError(format!("JSON parse error: {} — body starts with: {}", e, body_excerpt(&body, 200)))
        })
    }

    /// Check the stored token still works for this user.
    pub fn ping(&self) -> Result<(), JellyfinError> {
        self.get_json(&format!("/Users/{}", urlencoding::encode(&self.user_id)), "")?;
        Ok(())
    }

    /// One page of the user's songs and videos: the parsed tracks, how many items
    /// the page held (before id-less ones were dropped — what paging must
    /// count), and the server's total. A page without an `Items` array is an
    /// error, never an empty page: an empty page ends the sync and prunes.
    pub fn get_tracks_page(&self, start: u32, limit: u32) -> Result<TracksPage, JellyfinError> {
        let query = format!(
            "userId={}&IncludeItemTypes={}&Recursive=true&Fields={}&SortBy=SortName&SortOrder=Ascending\
             &EnableImages=false&EnableUserData=false&StartIndex={}&Limit={}",
            urlencoding::encode(&self.user_id),
            ITEM_TYPES,
            ITEM_FIELDS,
            start,
            limit
        );
        let json = self.get_json("/Items", &query)?;
        let items = json["Items"]
            .as_array()
            .ok_or_else(|| JellyfinError("The server's item list had no items field — is the URL a Jellyfin server?".into()))?;
        Ok(TracksPage {
            tracks: items.iter().filter_map(parse_track).collect(),
            item_count: items.len() as u64,
            total: json["TotalRecordCount"].as_u64(),
        })
    }

    /// URL of the cover for one song (the album's, else the song's own), or
    /// `Ok(None)` when Jellyfin has none. **Carries the credential.**
    pub fn cover_url_for_item(&self, item_id: &str, max_width: u32, timeout: Duration) -> Result<Option<String>, JellyfinError> {
        let query = format!(
            "userId={}&ids={}&Fields=ParentId&EnableImages=true",
            urlencoding::encode(&self.user_id),
            urlencoding::encode(item_id)
        );
        let json = self.get_json_within("/Items", &query, Some(timeout))?;
        let Some(item) = json["Items"].as_array().and_then(|a| a.first()) else {
            return Ok(None);
        };
        Ok(cover_item(item).map(|(id, tag)| {
            format!(
                "{}/Items/{}/Images/Primary?maxWidth={}&quality=90&tag={}&{}",
                self.base_url,
                urlencoding::encode(&id),
                max_width,
                urlencoding::encode(&tag),
                self.token_query()
            )
        }))
    }

    /// One item by id, with extra `fields`, or `None` when the user can't see it.
    fn item(&self, item_id: &str, fields: &str, timeout: Duration) -> Result<Option<Value>, JellyfinError> {
        let query = format!(
            "userId={}&ids={}&Fields={}&EnableImages=true",
            urlencoding::encode(&self.user_id),
            urlencoding::encode(item_id),
            fields
        );
        let json = self.get_json_within("/Items", &query, Some(timeout))?;
        Ok(json["Items"].as_array().and_then(|a| a.first()).cloned())
    }

    /// GET an image (`path` + `query`, the token added — `token_query`) and return its bytes;
    /// anything but an image answer is an error. The URL carries the token, so
    /// nothing here logs it.
    fn get_image(&self, path: &str, query: &str, timeout: Duration) -> Result<Vec<u8>, JellyfinError> {
        let url = format!(
            "{}{}?{}{}{}",
            self.base_url,
            path,
            query,
            if query.is_empty() { "" } else { "&" },
            self.token_query()
        );
        let start = std::time::Instant::now();
        let resp = http()?
            .get(&url)
            .timeout(timeout)
            .send()
            .map_err(|e| JellyfinError(format!("HTTP error: {}", crate::error_chain::err_chain(&e.without_url()))))?;
        let status = resp.status();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        log::info!("HTTP GET jellyfin{} (image) -> {} ({:.0}ms)", path, status, start.elapsed().as_secs_f64() * 1000.0);
        if !status.is_success() {
            return Err(status_error(status, ""));
        }
        if !content_type.starts_with("image/") {
            return Err(JellyfinError(format!("the server sent {} instead of an image", content_type)));
        }
        let bytes = resp.bytes().map_err(|e| JellyfinError(format!("Failed to read image: {}", e.without_url())))?;
        if bytes.is_empty() {
            return Err(JellyfinError("the server sent an empty image".into()));
        }
        Ok(bytes.to_vec())
    }

    /// The people each film of `ids` is tagged with (`participants_of`), by
    /// item id. Asked in batches of `CREDIT_BATCH`, since each item carries
    /// its whole credits list.
    pub fn film_participants(&self, ids: &[String]) -> Result<HashMap<String, Vec<String>>, JellyfinError> {
        let mut out = HashMap::new();
        for chunk in ids.chunks(CREDIT_BATCH) {
            let joined: Vec<String> = chunk.iter().map(|i| urlencoding::encode(i).into_owned()).collect();
            let query = format!(
                "userId={}&ids={}&Fields=People&EnableImages=false&EnableUserData=false",
                urlencoding::encode(&self.user_id),
                joined.join(",")
            );
            let json = self.get_json("/Items", &query)?;
            for item in json["Items"].as_array().into_iter().flatten() {
                if let Some(id) = str_field(item, "Id") {
                    out.insert(id, participants_of(item));
                }
            }
        }
        Ok(out)
    }

    /// What the item says about itself (`ItemInfo`), or `None` when the user
    /// can't see it.
    pub fn item_info(&self, item_id: &str, timeout: Duration) -> Result<Option<ItemInfo>, JellyfinError> {
        Ok(self.item(item_id, INFO_FIELDS, timeout)?.map(|v| parse_item_info(&v)))
    }

    /// A JPEG to stand in for a video's thumbnail (`artwork_choice`), resized by
    /// the server to `max_width`. `Ok(None)` when the item has no artwork.
    pub fn video_artwork(&self, item_id: &str, max_width: u32, timeout: Duration) -> Result<Option<Vec<u8>>, JellyfinError> {
        let Some(item) = self.item(item_id, "ParentId", timeout)? else { return Ok(None) };
        let Some((kind, index)) = artwork_choice(&item) else { return Ok(None) };
        let path = format!("/Items/{}/Images/{}/{}", urlencoding::encode(item_id), kind, index);
        let query = format!("maxWidth={}&quality=90&format=Jpg", max_width);
        self.get_image(&path, &query, timeout).map(Some)
    }

    /// The thumbnails nearest `times` (seconds) from the item's trickplay
    /// sheets, cropped out of each sheet — every sheet fetched once.
    /// `Ok(None)` when the server made no trickplay set for this video.
    pub fn trickplay_tiles(&self, item_id: &str, times: &[f64], timeout: Duration) -> Result<Option<Vec<image::RgbImage>>, JellyfinError> {
        let Some(item) = self.item(item_id, "Trickplay", timeout)? else { return Ok(None) };
        let Some(set) = pick_trickplay(&item) else { return Ok(None) };
        let mut sheets: HashMap<u32, image::RgbImage> = HashMap::new();
        let mut tiles = Vec::with_capacity(times.len());
        for &t in times {
            let (sheet, x, y) = set.locate(t);
            if !sheets.contains_key(&sheet) {
                let path = format!("/Videos/{}/Trickplay/{}/{}.jpg", urlencoding::encode(item_id), set.width, sheet);
                let query = format!("mediaSourceId={}", urlencoding::encode(&set.media_source_id));
                let bytes = self.get_image(&path, &query, timeout)?;
                let img = image::load_from_memory(&bytes)
                    .map_err(|e| JellyfinError(format!("unreadable trickplay sheet: {}", e)))?
                    .to_rgb8();
                sheets.insert(sheet, img);
            }
            let img = &sheets[&sheet];
            let (w, h) = (set.thumb_w.min(img.width().saturating_sub(x)), set.thumb_h.min(img.height().saturating_sub(y)));
            if w == 0 || h == 0 {
                return Err(JellyfinError("a trickplay sheet is smaller than its description".into()));
            }
            tiles.push(image::imageops::crop_imm(img, x, y, w, h).to_image());
        }
        Ok(Some(tiles))
    }

    /// A server-side transcode to `container` with `codec` at `bitrate` bps —
    /// the MP3 / AAC choices of a mixtape export (the download modal only
    /// offers the original). `stream.{container}` is the endpoint form
    /// Jellyfin names the output container by. **Carries the credential.**
    pub fn transcode_url(&self, item_id: &str, container: &str, codec: &str, bitrate: u32) -> String {
        format!(
            "{}/Audio/{}/stream.{}?audioCodec={}&audioBitRate={}&{}",
            self.base_url,
            urlencoding::encode(item_id),
            container,
            codec,
            bitrate,
            self.token_query()
        )
    }

    /// URL of the picture of the artist called `artist_name` on item `item_id`
    /// (the song's `ArtistItems` / `AlbumArtists`, then that artist item's
    /// Primary image), or `None` when the song credits no such artist or the
    /// artist has no picture. **Carries the credential.**
    pub fn artist_image_url(
        &self,
        item_id: &str,
        artist_name: &str,
        max_width: u32,
        timeout: Duration,
    ) -> Result<Option<String>, JellyfinError> {
        let Some(song) = self.item(item_id, "", timeout)? else {
            return Ok(None);
        };
        let credits = crate::media_server::jellyfin_item_credits(&song);
        let Some(artist_id) = crate::media_server::credited_artist_id(&credits, artist_name) else {
            return Ok(None);
        };
        let Some(artist) = self.item(&artist_id, "", timeout)? else {
            return Ok(None);
        };
        Ok(str_field(&artist["ImageTags"], "Primary").map(|tag| {
            format!(
                "{}/Items/{}/Images/Primary?maxWidth={}&quality=90&tag={}&{}",
                self.base_url,
                urlencoding::encode(&artist_id),
                max_width,
                urlencoding::encode(&tag),
                self.token_query()
            )
        }))
    }

    /// A song's lyrics (`/Audio/{id}/Lyrics`, Jellyfin 10.9+), or `None` when
    /// it has none — Jellyfin answers that with 404, which here is no error.
    pub fn lyrics(&self, item_id: &str, timeout: Duration) -> Result<Option<crate::media_server::ServerLyrics>, JellyfinError> {
        let path = format!("/Audio/{}/Lyrics", urlencoding::encode(item_id));
        let start = std::time::Instant::now();
        let resp = http()?
            .get(format!("{}{}", self.base_url, path))
            .header(reqwest::header::AUTHORIZATION, auth_header(Some(&self.token), None))
            .header(reqwest::header::ACCEPT, "application/json")
            .timeout(timeout)
            .send()
            .map_err(|e| JellyfinError(format!("HTTP error: {}", crate::error_chain::err_chain(&e.without_url()))))?;
        let status = resp.status();
        log::info!("HTTP GET jellyfin/Audio/…/Lyrics -> {} ({:.0}ms)", status, start.elapsed().as_secs_f64() * 1000.0);
        if status == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let body = resp
            .text()
            .map_err(|e| JellyfinError(format!("Failed to read response body: {}", e.without_url())))?;
        if !status.is_success() {
            return Err(status_error(status, &body));
        }
        let json: Value = serde_json::from_str(&body)
            .map_err(|e| JellyfinError(format!("JSON parse error: {} — body starts with: {}", e, body_excerpt(&body, 200))))?;
        Ok(crate::media_server::parse_jellyfin_lyrics(&json))
    }

    /// POST a JSON body (or none) to `path_and_query`; the answer is only
    /// checked for success. `label` is what the log names — never the URL.
    fn post(&self, path_and_query: &str, body: Option<Value>, label: &str) -> Result<reqwest::StatusCode, JellyfinError> {
        let start = std::time::Instant::now();
        let mut req = http()?
            .post(format!("{}{}", self.base_url, path_and_query))
            .header(reqwest::header::AUTHORIZATION, auth_header(Some(&self.token), None))
            .timeout(PLAYSTATE_TIMEOUT);
        req = match body {
            Some(b) => req.json(&b),
            None => req.header(reqwest::header::CONTENT_LENGTH, 0),
        };
        let resp = req
            .send()
            .map_err(|e| JellyfinError(format!("HTTP error: {}", crate::error_chain::err_chain(&e.without_url()))))?;
        let status = resp.status();
        log::info!("HTTP POST jellyfin/{} -> {} ({:.0}ms)", label, status, start.elapsed().as_secs_f64() * 1000.0);
        if !status.is_success() && status != reqwest::StatusCode::NOT_FOUND {
            let body = resp.text().unwrap_or_default();
            return Err(status_error(status, &body));
        }
        Ok(status)
    }

    /// Report one playback event for `item_id` to the user's sessions
    /// (`/Sessions/Playing`, `…/Progress`, `…/Stopped`), which is what keeps
    /// the item's resume point and Continue Watching in step with Vibo.
    /// `Stopped` near the end also marks it played, Jellyfin's own rule.
    pub fn report_playstate(&self, item_id: &str, event: crate::media_server::PlayEvent, position_secs: f64, paused: bool) -> Result<(), JellyfinError> {
        let ticks = (position_secs.max(0.0) * 10_000_000.0) as i64;
        let (path, label, body) = match event {
            crate::media_server::PlayEvent::Started => (
                "/Sessions/Playing",
                "Sessions/Playing",
                serde_json::json!({ "ItemId": item_id, "PositionTicks": ticks, "IsPaused": paused, "CanSeek": true, "PlayMethod": "DirectStream" }),
            ),
            crate::media_server::PlayEvent::Progress => (
                "/Sessions/Playing/Progress",
                "Sessions/Playing/Progress",
                serde_json::json!({ "ItemId": item_id, "PositionTicks": ticks, "IsPaused": paused, "CanSeek": true, "PlayMethod": "DirectStream",
                                    "EventName": if paused { "pause" } else { "timeupdate" } }),
            ),
            crate::media_server::PlayEvent::Stopped => (
                "/Sessions/Playing/Stopped",
                "Sessions/Playing/Stopped",
                serde_json::json!({ "ItemId": item_id, "PositionTicks": ticks }),
            ),
            crate::media_server::PlayEvent::Played => return self.mark_played(item_id),
        };
        let status = self.post(path, Some(body), label)?;
        if status == reqwest::StatusCode::NOT_FOUND {
            return Err(JellyfinError("The server doesn't know this item any more".into()));
        }
        Ok(())
    }

    /// Mark the item played for this user: `/UserPlayedItems/{id}` (10.9+),
    /// else the older `/Users/{user}/PlayedItems/{id}` the route replaced.
    fn mark_played(&self, item_id: &str) -> Result<(), JellyfinError> {
        let id = urlencoding::encode(item_id);
        let user = urlencoding::encode(&self.user_id);
        let status = self.post(&format!("/UserPlayedItems/{}?userId={}", id, user), None, "UserPlayedItems")?;
        if status != reqwest::StatusCode::NOT_FOUND {
            return Ok(());
        }
        let status = self.post(&format!("/Users/{}/PlayedItems/{}", user, id), None, "Users/PlayedItems")?;
        if status == reqwest::StatusCode::NOT_FOUND {
            return Err(JellyfinError("The server doesn't know this item any more".into()));
        }
        Ok(())
    }

    /// End this token's session on the server (`POST /Sessions/Logout`), so a
    /// token Vibo no longer uses doesn't stay valid in the user's device list.
    /// Best-effort: a failure is logged, never returned.
    pub fn logout(&self) {
        let result = http().and_then(|c| {
            c.post(format!("{}/Sessions/Logout", self.base_url))
                .header(reqwest::header::AUTHORIZATION, auth_header(Some(&self.token), None))
                .timeout(Duration::from_secs(10))
                .send()
                .map_err(|e| JellyfinError(e.without_url().to_string()))
        });
        match result {
            Ok(resp) => log::info!("HTTP POST jellyfin/Sessions/Logout -> {}", resp.status()),
            Err(e) => log::warn!("Couldn't sign out an unused Jellyfin session: {}", e),
        }
    }

    /// The untouched original file (`static=true` never transcodes). Used for
    /// both playback and "Source original" downloads — the static stream needs
    /// no download permission on the server, unlike `/Items/{id}/Download`.
    /// **Carries the credential.**
    pub fn stream_url(&self, item_id: &str) -> String {
        self.stream_url_for(item_id, false)
    }

    /// The untouched original of a song (`/Audio/`) or a video (`/Videos/`).
    /// Jellyfin serves each kind only from its own endpoint. **Carries the
    /// credential.** Not pure: may probe the server once (`token_query`).
    pub fn stream_url_for(&self, item_id: &str, video: bool) -> String {
        if video {
            return format!(
                "{}/Videos/{}/stream?static=true&{}",
                self.base_url,
                urlencoding::encode(item_id),
                self.token_query()
            );
        }
        format!(
            "{}/Audio/{}/stream?static=true&{}",
            self.base_url,
            urlencoding::encode(item_id),
            self.token_query()
        )
    }
}

/// Mirror the user's Jellyfin audio library into `collection_id`: upsert every
/// item, then prune rows the server no longer has. Returns the number pruned.
/// `progress_callback(synced, total)` counts tracks.
/// Save on the collection what a probe in this run found the server to be, so
/// a later run whose probe fails still builds URLs the server accepts. Nothing
/// is written when no probe has answered. Best-effort: a failed write only
/// costs that fallback.
pub fn remember_server_flavor(db: &Database, collection_id: i64, client: &JellyfinClient) {
    if let Some(f) = client.learnt_flavor() {
        if let Err(e) = db.set_collection_server_flavor(collection_id, f.as_str()) {
            log::warn!("jellyfin: couldn't save the server type of collection {collection_id}: {e}");
        }
    }
}

pub fn sync_collection(
    db: &Arc<Database>,
    client: &JellyfinClient,
    collection_id: i64,
    progress_callback: impl Fn(u64, u64) + Send,
) -> Result<u64, String> {
    let start = std::time::Instant::now();
    // A sync reaches the server anyway: re-ask what it is (it can change behind
    // one URL) and save the answer.
    client.refresh_flavor();
    remember_server_flavor(db, collection_id, client);
    let existing_paths: HashSet<String> = db
        .get_track_paths_for_collection(collection_id)
        .map_err(|e| e.to_string())?
        .into_iter()
        .collect();
    let mut seen_paths: HashSet<String> = HashSet::new();

    // Name → row id, so a 20k-track library doesn't do a lookup per track.
    let mut artist_ids: HashMap<String, Option<i64>> = HashMap::new();
    let mut album_ids: HashMap<(String, Option<i64>), Option<i64>> = HashMap::new();
    let mut artist_id_for = |db: &Database, name: Option<&str>| -> Option<i64> {
        let name = real_artist_name(name)?;
        *artist_ids
            .entry(name.to_string())
            .or_insert_with(|| db.get_or_create_artist(name).ok())
    };

    let mut offset = 0u32;
    let mut synced = 0u64;
    let mut total = 0u64;
    loop {
        // A failed page fails the whole sync: pruning against a partial view
        // would delete tracks that still exist (see `sync::sync_collection`).
        let page = client.get_tracks_page(offset, PAGE_SIZE).map_err(|e| e.to_string())?;
        if offset == 0 {
            total = page.total.unwrap_or(0);
            progress_callback(0, total);
        }
        let tracks = page.tracks;
        // Films: ask for their people (small batches) — they become the film's
        // tags. A failed lookup costs only those tags (the next sync adds them);
        // the sync goes on.
        let film_ids: Vec<String> = tracks.iter().filter(|t| t.is_film).map(|t| t.id.clone()).collect();
        let participants = if film_ids.is_empty() {
            HashMap::new()
        } else {
            client.film_participants(&film_ids).unwrap_or_else(|e| {
                log::warn!("Couldn't read the people of {} Jellyfin films: {}", film_ids.len(), e);
                HashMap::new()
            })
        };
        for track in &tracks {
            seen_paths.insert(track.id.clone());

            // A film is no artist's and no album's (`JellyfinTrack::is_film`):
            // a resync of a film filed under its director before this clears it,
            // and `recompute_counts` drops the emptied artist rows.
            let (track_artist_id, album_artist_id, album_id) = if track.is_film {
                (None, None, None)
            } else {
                let track_artist_id = artist_id_for(db, first_real_artist(track));
                // The album files under its album artist (ALBUMARTIST ?? artist),
                // the same rule the scanner uses.
                let album_artist_id = match track.album_artist.as_deref().and_then(|n| real_artist_name(Some(n))) {
                    Some(name) => artist_id_for(db, Some(name)),
                    None => track_artist_id,
                };
                let album_id = real_album_title(track.album.as_deref()).and_then(|title| {
                    *album_ids
                        .entry((title.to_string(), album_artist_id))
                        .or_insert_with(|| db.get_or_create_album(title, album_artist_id, track.year).ok())
                });
                (track_artist_id, album_artist_id, album_id)
            };
            // A film's people are tags: whole names, never split like a genre
            // field ("Crosby, Stills & Nash" is one band, a name one person).
            let people: &[String] = participants.get(&track.id).map(Vec::as_slice).unwrap_or(&[]);

            match db.upsert_track_with_added_at(
                &track.id,
                &track.title,
                track_artist_id.or(album_artist_id),
                album_id,
                track.track_number,
                track.duration_secs,
                track.container.as_deref(),
                track.size,
                None,
                Some(collection_id),
                track.year,
                track.created,
                // The item's own type, never inferred from its container.
                Some(media_type_of(track)),
            ) {
                Ok(track_db_id) => {
                    for genre in &track.genres {
                        for genre_name in crate::scanner::split_genres(Some(genre)) {
                            match db.get_or_create_tag(&genre_name) {
                                Ok(tag_id) => {
                                    if let Err(e) = db.add_track_tag(track_db_id, tag_id) {
                                        log::warn!("Failed to tag synced track {}: {}", track_db_id, e);
                                    }
                                }
                                Err(e) => log::warn!("Failed to create tag {:?}: {}", genre_name, e),
                            }
                        }
                    }
                    for person in people {
                        match db.get_or_create_tag(person) {
                            Ok(tag_id) => {
                                if let Err(e) = db.add_track_tag(track_db_id, tag_id) {
                                    log::warn!("Failed to tag synced film {}: {}", track_db_id, e);
                                }
                            }
                            Err(e) => log::warn!("Failed to create tag {:?}: {}", person, e),
                        }
                    }
                    if let Some(et) = crate::models::replaygain_extra_tags_json(track.normalization_gain, None, None, None) {
                        let _ = db.set_track_extra_tags(track_db_id, Some(&et));
                    }
                }
                Err(e) => log::warn!("Failed to store Jellyfin item {}: {}", track.id, e),
            }
            synced += 1;
            if synced % 100 == 0 {
                progress_callback(synced, total.max(synced));
            }
        }
        // Paging counts the page's items, not the tracks parsed from them (an
        // id-less item would otherwise end the walk early, and the prune below
        // would delete every row not yet seen). A full page continues unless
        // the server's total says it was the last.
        let seen_through = offset as u64 + page.item_count;
        if page.item_count < PAGE_SIZE as u64 || page.total.is_some_and(|t| seen_through >= t) {
            break;
        }
        offset += PAGE_SIZE;
    }
    progress_callback(synced, total.max(synced));

    let removed: Vec<String> = existing_paths.into_iter().filter(|p| !seen_paths.contains(p)).collect();
    let removed_count = removed.len() as u64;
    db.delete_tracks_by_paths_in_collection(collection_id, &removed)
        .map_err(|e| e.to_string())?;

    db.rebuild_fts().map_err(|e| e.to_string())?;
    db.recompute_counts().map_err(|e| e.to_string())?;
    let _ = db.reconcile_track_likes_from_entity_likes();
    db.update_collection_synced(collection_id, start.elapsed().as_secs_f64())
        .map_err(|e| e.to_string())?;
    Ok(removed_count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{BufRead, BufReader, Read, Write};

    #[test]
    fn test_parse_track_reads_jellyfin_fields() {
        let t = parse_track(&json!({
            "Id": "abc", "Name": "So What", "Artists": ["Miles Davis", " "],
            "Album": "Kind of Blue", "AlbumArtist": "Miles Davis",
            "IndexNumber": 1, "RunTimeTicks": 5_640_000_000i64, "ProductionYear": 1959,
            "Genres": ["Jazz; Modal"], "DateCreated": "2023-04-12T10:22:33.0000000Z",
            "Container": "flac", "MediaSources": [{ "Size": 12345 }], "NormalizationGain": -6.5
        }))
        .unwrap();
        assert_eq!(t.id, "abc");
        assert_eq!(t.artists, vec!["Miles Davis".to_string()]);
        assert_eq!(t.duration_secs, Some(564.0));
        assert_eq!(t.year, Some(1959));
        assert_eq!(t.created, Some(1_681_294_953));
        assert_eq!(t.container.as_deref(), Some("flac"));
        assert_eq!(t.size, Some(12345));
        assert_eq!(t.normalization_gain, Some(-6.5));
    }

    #[test]
    fn test_parse_track_takes_the_first_of_a_container_list_and_needs_an_id() {
        let t = parse_track(&json!({ "Id": "x", "MediaSources": [{ "Container": "MOV,mp4,m4a,3gp,3g2,mj2" }] })).unwrap();
        assert_eq!(t.container.as_deref(), Some("m4a"), "an M4A must not be stored as a video container");
        assert_eq!(t.title, "Unknown");
        assert!(parse_track(&json!({ "Name": "no id" })).is_none());
    }

    #[test]
    fn test_movies_and_home_videos_are_films_and_music_videos_are_not() {
        let film = |ty: &str| parse_track(&json!({ "Id": "x", "Type": ty })).unwrap().is_film;
        assert!(film("Movie") && film("Video"));
        assert!(!film("MusicVideo") && !film("Audio"));
    }

    #[test]
    fn test_a_films_people_are_directors_then_writers_then_the_billed_cast() {
        let mut people = vec![
            json!({ "Name": "Al Pacino", "Type": "Actor" }),
            json!({ "Name": "Michael Mann", "Type": "Director" }),
            json!({ "Name": "Art Linson", "Type": "Producer" }),
            json!({ "Name": "Michael Mann", "Type": "Writer" }),
            json!({ "Name": "", "Type": "Actor" }),
        ];
        for i in 0..15 {
            people.push(json!({ "Name": format!("Extra {i}"), "Type": "Actor" }));
        }
        let names = participants_of(&json!({ "People": people }));
        assert_eq!(&names[..3], &["Michael Mann", "Al Pacino", "Extra 0"], "director once, then billing order");
        assert_eq!(names.len(), 1 + FILM_CAST_TAGS, "producers left out, cast capped");
        assert!(!names.iter().any(|n| n.is_empty()));
        assert!(participants_of(&json!({})).is_empty());
    }

    #[test]
    fn test_a_placeholder_artist_is_no_artist() {
        let mut t = parse_track(&json!({ "Id": "m", "Type": "MusicVideo", "Artists": ["Unknown Artist"] })).unwrap();
        assert_eq!(first_real_artist(&t), None);
        t.artists = vec!["[Unknown Artist]".into(), "Mono".into()];
        assert_eq!(first_real_artist(&t), Some("Mono"));
    }

    #[test]
    fn test_item_info_reads_the_page_details() {
        let info = parse_item_info(&json!({
            "Overview": "A cop hunts a thief.", "Taglines": [" A Los Angeles crime saga "],
            "People": [{ "Name": "Al Pacino", "Role": "Vincent Hanna", "Type": "Actor" }, { "Type": "Actor" }],
            "Studios": [{ "Name": "Warner Bros." }], "CommunityRating": 8.3, "CriticRating": 0,
            "OfficialRating": "R", "PremiereDate": "1995-12-15T00:00:00.0000000Z",
            "ProviderIds": { "Imdb": "tt0113277", "Tmdb": "949" }
        }));
        assert_eq!(info.tagline.as_deref(), Some("A Los Angeles crime saga"));
        assert_eq!(info.people.len(), 1, "a nameless credit is dropped");
        assert_eq!(info.people[0].role, "Vincent Hanna");
        assert_eq!(info.critic_rating, None, "a zero rating is no rating");
        assert_eq!(info.premiere_date.as_deref(), Some("1995-12-15"));
        assert_eq!((info.imdb_id.as_deref(), info.tmdb_id.as_deref()), (Some("tt0113277"), Some("949")));
    }

    #[test]
    fn test_pick_trickplay_prefers_the_widest_set_that_fits_and_locates_tiles() {
        let item = json!({ "Id": "m1", "Trickplay": { "m1": {
            "320": { "Width": 320, "Height": 180, "TileWidth": 10, "TileHeight": 10, "ThumbnailCount": 250, "Interval": 10000 },
            "1280": { "Width": 1280, "Height": 720, "TileWidth": 2, "TileHeight": 2, "ThumbnailCount": 250, "Interval": 10000 }
        } } });
        let t = pick_trickplay(&item).unwrap();
        assert_eq!((t.width, t.thumb_w, t.cols, t.media_source_id.as_str()), (320, 320, 10, "m1"));
        assert_eq!(t.locate(0.0), (0, 0, 0));
        // 125s → thumbnail 13 (rounded): row 1, column 3 of sheet 0.
        assert_eq!(t.locate(125.0), (0, 3 * 320, 180));
        // 1005s → thumbnail 101: sheet 1, first row, second column.
        assert_eq!(t.locate(1005.0), (1, 320, 0));
        // Past the end clamps to the last thumbnail (249: sheet 2, row 4, col 9).
        assert_eq!(t.locate(99_999.0), (2, 9 * 320, 4 * 180));
        assert_eq!(pick_trickplay(&json!({ "Id": "m1" })), None);
        assert_eq!(pick_trickplay(&json!({ "Id": "m1", "Trickplay": {} })), None);
    }

    #[test]
    fn test_artwork_prefers_a_backdrop_then_thumb_then_poster() {
        assert_eq!(artwork_choice(&json!({ "BackdropImageTags": ["b"], "ImageTags": { "Thumb": "t", "Primary": "p" } })), Some(("Backdrop", 0)));
        assert_eq!(artwork_choice(&json!({ "BackdropImageTags": [], "ImageTags": { "Thumb": "t", "Primary": "p" } })), Some(("Thumb", 0)));
        assert_eq!(artwork_choice(&json!({ "ImageTags": { "Primary": "p" } })), Some(("Primary", 0)));
        assert_eq!(artwork_choice(&json!({ "ImageTags": {} })), None);
    }

    #[test]
    fn test_video_items_are_stored_with_a_video_container() {
        let movie = parse_track(&json!({ "Id": "m", "Name": "Heat", "Type": "Movie", "Container": "mkv", "ProductionYear": 1995 })).unwrap();
        assert!(movie.is_video);
        assert_eq!(media_type_of(&movie), "video");
        assert_eq!(movie.container.as_deref(), Some("mkv"));
        assert!(movie.artists.is_empty());
        let mv = parse_track(&json!({ "Id": "v", "Type": "MusicVideo", "Container": "mov,mp4,m4a,3gp,3g2,mj2" })).unwrap();
        assert_eq!(mv.container.as_deref(), Some("mp4"), "an MP4 video stays video, never m4a");
        let song = parse_track(&json!({ "Id": "s", "Type": "Audio", "Container": "mov,mp4,m4a" })).unwrap();
        assert!(!song.is_video);
        assert_eq!(media_type_of(&song), "audio");
        assert_eq!(song.container.as_deref(), Some("m4a"));
        assert_eq!(video_container(Some("matroska,webm")).as_deref(), Some("mkv"));
        // No container the app knows: left empty, never guessed — the item's
        // type still makes it a video.
        let ts = parse_track(&json!({ "Id": "t", "Type": "Video", "Container": "mpegts" })).unwrap();
        assert_eq!(ts.container.as_deref(), Some("ts"), "a container the scanner doesn't list is still the file's");
        assert_eq!(media_type_of(&ts), "video");
        let odd = parse_track(&json!({ "Id": "o", "Type": "Video", "Container": "raw_dv_stream" })).unwrap();
        assert_eq!(odd.container, None, "nothing that reads as an extension: left empty");
        assert_eq!(media_type_of(&odd), "video", "the type still makes it a video");
        assert_eq!(video_container(None), None);
    }

    #[test]
    fn test_video_streams_from_the_videos_endpoint() {
        let c = JellyfinClient::from_stored("http://jf:8096", "tok", "u1");
        assert_eq!(c.stream_url_for("m1", true), "http://jf:8096/Videos/m1/stream?static=true&ApiKey=tok");
        assert_eq!(c.stream_url_for("s1", false), "http://jf:8096/Audio/s1/stream?static=true&ApiKey=tok");
    }

    #[test]
    fn test_audio_container_never_picks_a_video_container() {
        assert_eq!(audio_container("flac").as_deref(), Some("flac"));
        assert_eq!(audio_container("mov,mp4,m4a,3gp,3g2,mj2").as_deref(), Some("m4a"));
        assert_eq!(audio_container("mov,mp4").as_deref(), Some("m4a"));
        assert_eq!(audio_container(" MP3 ").as_deref(), Some("mp3"));
        assert_eq!(audio_container(" , ").as_deref(), None);
    }

    #[test]
    fn test_body_excerpt_cuts_on_a_character_boundary() {
        let body = "Ж".repeat(150); // 300 bytes, 2 per char
        assert_eq!(body_excerpt(&body, 201).len(), 200);
        assert_eq!(body_excerpt("short", 200), "short");
    }

    #[test]
    fn test_cover_prefers_the_album_image_then_the_songs_own() {
        let both = json!({ "Id": "s", "AlbumId": "a", "AlbumPrimaryImageTag": "t1", "ImageTags": { "Primary": "t2" } });
        assert_eq!(cover_item(&both), Some(("a".into(), "t1".into())));
        let own = json!({ "Id": "s", "AlbumId": "a", "ImageTags": { "Primary": "t2" } });
        assert_eq!(cover_item(&own), Some(("s".into(), "t2".into())));
        assert_eq!(cover_item(&json!({ "Id": "s", "ImageTags": {} })), None);
    }

    #[test]
    fn test_stream_url_is_the_static_original_with_the_non_legacy_key() {
        let c = JellyfinClient::from_stored("https://jf.example.com/", "tok en", "u1");
        let url = c.stream_url("item1");
        assert_eq!(url, "https://jf.example.com/Audio/item1/stream?static=true&ApiKey=tok%20en");
        assert!(!url.contains("api_key"), "the legacy spelling is refused by Jellyfin 12");
    }

    #[test]
    fn test_public_info_tells_jellyfin_from_emby() {
        // Jellyfin 10.x names itself.
        let jf = json!({ "ServerName": "box", "Version": "10.10.7", "ProductName": "Jellyfin Server", "Id": "a1" });
        assert_eq!(flavor_from_public_info(&jf), Some(ServerFlavor::Jellyfin));
        // Emby 4.9.5's answer, verbatim shape: no ProductName at all.
        let emby = json!({ "LocalAddresses": [], "RemoteAddresses": [], "ServerName": "NONAS", "Version": "4.9.5.0", "Id": "a9fc" });
        assert_eq!(flavor_from_public_info(&emby), Some(ServerFlavor::Emby));
        assert_eq!(flavor_from_public_info(&json!({ "ProductName": "Emby Server", "Id": "x" })), Some(ServerFlavor::Emby));
        // Not that server's answer: unknown, so nothing is cached as known.
        assert_eq!(flavor_from_public_info(&json!({ "error": "nope" })), None);
        assert_eq!(flavor_from_public_info(&json!("html")), None);
    }

    #[test]
    fn test_emby_urls_carry_the_token_as_api_key() {
        let base = "http://emby-test.invalid:8096";
        remember_flavor(base, ServerFlavor::Emby);
        let c = JellyfinClient::from_stored(base, "tok en", "u1");
        assert_eq!(c.stream_url_for("m1", true), format!("{base}/Videos/m1/stream?static=true&api_key=tok%20en"));
        assert_eq!(c.stream_url_for("s1", false), format!("{base}/Audio/s1/stream?static=true&api_key=tok%20en"));
        let t = c.transcode_url("s1", "mp3", "mp3", 320000);
        assert!(t.ends_with("&api_key=tok%20en") && !t.contains("ApiKey"), "{t}");
    }

    #[test]
    fn test_an_unprobed_server_keeps_the_jellyfin_spelling() {
        // A probe that can't answer (here: tests never touch the network)
        // falls back to Jellyfin's form, the client's native one.
        let c = JellyfinClient::from_stored("http://unprobed.invalid:8096", "tok", "u1");
        assert_eq!(c.flavor(), ServerFlavor::Jellyfin);
        assert!(c.stream_url("x").ends_with("&ApiKey=tok"));
    }

    fn scripted_left(base: &str) -> usize {
        SCRIPTED_PROBES.lock().unwrap().iter().filter(|(u, _, _)| u == base).count()
    }

    #[test]
    fn test_a_saved_type_answers_without_a_probe_and_survives_a_failed_one() {
        // Saved Emby, nothing learnt this run: no probe runs at all.
        let base = "http://saved-emby.invalid:8096";
        script_probe(base, Some(ServerFlavor::Jellyfin), Duration::ZERO);
        let c = JellyfinClient::from_stored(base, "tok", "u1").with_saved_flavor(Some("emby"));
        assert!(c.stream_url_for("m", true).ends_with("&api_key=tok"));
        assert_eq!(scripted_left(base), 1, "the saved type is used without probing");
        SCRIPTED_PROBES.lock().unwrap().retain(|(u, _, _)| u != base);

        // Saved Emby, and this run's probe failed (a NAS still waking up):
        // the saved type stands — this is what the 401 window was.
        let base = "http://saved-emby-down.invalid:8096";
        let c = JellyfinClient::from_stored(base, "tok", "u1").with_saved_flavor(Some("emby"));
        assert_eq!(c.refresh_flavor(), None);
        assert_eq!(c.flavor(), ServerFlavor::Emby);
        assert_eq!(JellyfinClient::from_stored(base, "t", "u").with_saved_flavor(Some("bogus")).flavor(), ServerFlavor::Jellyfin);
    }

    #[test]
    fn test_a_new_probe_overrides_what_was_known_and_a_failed_one_keeps_it() {
        // Emby replaced by Jellyfin at the same URL: the sign-in's re-ask wins
        // over both this run's earlier answer and the saved type.
        let base = "http://switched.invalid:8096";
        remember_flavor(base, ServerFlavor::Emby);
        script_probe(base, Some(ServerFlavor::Jellyfin), Duration::ZERO);
        let c = JellyfinClient::from_stored(base, "tok", "u1").with_saved_flavor(Some("emby"));
        assert_eq!(c.refresh_flavor(), Some(ServerFlavor::Jellyfin));
        assert_eq!(c.flavor(), ServerFlavor::Jellyfin);
        assert_eq!(c.learnt_flavor(), Some(ServerFlavor::Jellyfin));
        // A re-ask that fails forgets nothing.
        assert_eq!(c.refresh_flavor(), None);
        assert_eq!(c.flavor(), ServerFlavor::Jellyfin);
    }

    #[test]
    fn test_concurrent_first_uses_share_one_probe() {
        let base = "http://single-flight.invalid:8096";
        // One scripted answer: a second probe would find none and fail.
        script_probe(base, Some(ServerFlavor::Emby), Duration::from_millis(200));
        let answers: Vec<ServerFlavor> = std::thread::scope(|s| {
            let handles: Vec<_> = (0..6)
                .map(|_| s.spawn(|| JellyfinClient::from_stored(base, "tok", "u1").flavor()))
                .collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        assert!(answers.iter().all(|f| *f == ServerFlavor::Emby), "{answers:?}");
    }

    #[test]
    fn test_the_learnt_type_is_saved_on_the_collection() {
        let db = Database::new_in_memory().unwrap();
        let base = "http://saved-on-row.invalid:8096";
        let col = db
            .add_collection("jellyfin", "Emby", None, Some(base), Some("alice"), Some("tok"), Some("u1"), Some(AUTH_METHOD))
            .unwrap();
        assert_eq!(db.get_collection_credentials(col.id).unwrap().server_flavor, None);
        // Nothing learnt yet: nothing written.
        let c = JellyfinClient::from_stored(base, "tok", "u1");
        remember_server_flavor(&db, col.id, &c);
        assert_eq!(db.get_collection_credentials(col.id).unwrap().server_flavor, None);
        remember_flavor(base, ServerFlavor::Emby);
        remember_server_flavor(&db, col.id, &c);
        assert_eq!(db.get_collection_credentials(col.id).unwrap().server_flavor.as_deref(), Some("emby"));
        // And the stored client reads it back.
        let read = crate::commands::jellyfin_client_for(&db, col.id).unwrap();
        assert_eq!(read.saved_flavor, Some(ServerFlavor::Emby));
    }

    #[test]
    fn test_auth_header_carries_the_token_only_when_given() {
        let signin = auth_header(None, Some("dev1"));
        assert!(signin.starts_with("MediaBrowser Client=\"Viboplr\""));
        assert!(signin.contains("DeviceId=\"dev1\""));
        assert!(!signin.contains("Token="));
        assert!(auth_header(Some("t"), None).ends_with(", Token=\"t\""));
    }

    #[test]
    fn test_device_ids_are_unique_per_sign_in() {
        assert_ne!(new_device_id(), new_device_id());
    }

    /// A Jellyfin server on a local socket: sign-in, and two pages of items.
    /// What the fake server's playstate routes were sent, in order.
    static PLAYSTATE_LOG: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

    #[test]
    fn test_lyrics_come_back_timed_and_a_404_is_none() {
        let base = fake_server();
        let c = JellyfinClient::from_stored(&base, "tok", "u1");
        let l = c.lyrics("t2", Duration::from_secs(5)).unwrap().unwrap();
        assert_eq!(l.kind, "synced");
        assert_eq!(l.text, "[00:01.50]So what\n[00:20.00]Blue");
        assert_eq!(c.lyrics("t1", Duration::from_secs(5)).unwrap(), None);
    }

    #[test]
    fn test_artist_image_is_found_through_the_songs_credits() {
        let base = fake_server();
        let c = JellyfinClient::from_stored(&base, "tok", "u1");
        let url = c.artist_image_url("t2", "miles davis", 1200, Duration::from_secs(5)).unwrap().unwrap();
        assert!(url.starts_with(&format!("{}/Items/ar1/Images/Primary?maxWidth=1200", base)), "{url}");
        assert!(url.contains("tag=tg") && url.contains("ApiKey=tok"), "{url}");
        assert_eq!(c.artist_image_url("t2", "Coltrane", 1200, Duration::from_secs(5)).unwrap(), None);
    }

    #[test]
    fn test_playstate_reports_ticks_and_marks_played_with_the_older_route_as_fallback() {
        use crate::media_server::PlayEvent;
        let base = fake_server();
        let c = JellyfinClient::from_stored(&base, "tok", "u1");
        c.report_playstate("t2", PlayEvent::Started, 0.0, false).unwrap();
        c.report_playstate("t2", PlayEvent::Progress, 12.5, true).unwrap();
        c.report_playstate("t2", PlayEvent::Stopped, 30.0, false).unwrap();
        c.report_playstate("t2", PlayEvent::Played, 30.0, false).unwrap();
        // A pre-10.9 server has no /UserPlayedItems.
        c.report_playstate("old", PlayEvent::Played, 0.0, false).unwrap();
        assert!(c.report_playstate("gone", PlayEvent::Played, 0.0, false).is_err());

        let log = PLAYSTATE_LOG.lock().unwrap().clone();
        assert!(log[0].starts_with("/Sessions/Playing {") && log[0].contains("\"ItemId\":\"t2\""), "{log:?}");
        assert!(log[1].starts_with("/Sessions/Playing/Progress ") && log[1].contains("\"PositionTicks\":125000000")
            && log[1].contains("\"IsPaused\":true") && log[1].contains("\"EventName\":\"pause\""), "{log:?}");
        assert!(log[2].starts_with("/Sessions/Playing/Stopped ") && log[2].contains("\"PositionTicks\":300000000"), "{log:?}");
        assert_eq!(log[3], "/UserPlayedItems/t2?userId=u1");
        assert_eq!(log[4], "/Users/u1/PlayedItems/old");
    }

    fn fake_server() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    continue;
                }
                let mut auth = String::new();
                let mut content_len = 0usize;
                let mut h = String::new();
                loop {
                    h.clear();
                    if reader.read_line(&mut h).map(|n| n <= 2).unwrap_or(true) {
                        break;
                    }
                    let lower = h.to_ascii_lowercase();
                    if lower.starts_with("authorization:") {
                        auth = h.clone();
                    }
                    if let Some(v) = lower.strip_prefix("content-length:") {
                        content_len = v.trim().parse().unwrap_or(0);
                    }
                }
                let mut body = vec![0u8; content_len];
                let _ = reader.read_exact(&mut body);
                let body = String::from_utf8_lossy(&body).to_string();

                let (status, json) = if line.starts_with("POST /Users/AuthenticateByName") {
                    if body.contains("\"Pw\":\"right\"") {
                        ("200 OK", r#"{"AccessToken":"tok","User":{"Id":"u1"}}"#.to_string())
                    } else {
                        ("401 Unauthorized", String::new())
                    }
                } else if auth.contains("Token=\"noitems\"") {
                    // A 200 that isn't an item list (a proxy page that happens to be JSON).
                    ("200 OK", r#"{"TotalRecordCount":5}"#.to_string())
                } else if !auth.contains("Token=\"tok\"") {
                    ("401 Unauthorized", String::new())
                } else if line.starts_with("GET /Audio/t2/Lyrics") {
                    ("200 OK", r#"{"Lyrics":[{"Text":"So what","Start":15000000},{"Text":"Blue","Start":200000000}]}"#.to_string())
                } else if line.starts_with("GET /Audio/") {
                    ("404 Not Found", String::new())
                } else if line.starts_with("POST /Sessions/Playing") {
                    let path = line.split_whitespace().nth(1).unwrap_or("").to_string();
                    PLAYSTATE_LOG.lock().unwrap().push(format!("{} {}", path, body));
                    ("204 No Content", String::new())
                } else if line.starts_with("POST /UserPlayedItems/t2?") || line.starts_with("POST /Users/u1/PlayedItems/old ") {
                    PLAYSTATE_LOG.lock().unwrap().push(line.split_whitespace().nth(1).unwrap_or("").to_string());
                    ("200 OK", "{}".to_string())
                } else if line.starts_with("POST ") {
                    ("404 Not Found", String::new())
                } else if line.contains("ids=t2&Fields=&") {
                    ("200 OK", r#"{"Items":[{"Id":"t2","ArtistItems":[{"Id":"ar1","Name":"Miles Davis"}],"AlbumArtists":[{"Id":"ar1","Name":"Miles Davis"}]}]}"#.to_string())
                } else if line.contains("ids=ar1&") {
                    ("200 OK", r#"{"Items":[{"Id":"ar1","ImageTags":{"Primary":"tg"}}]}"#.to_string())
                } else if line.contains("Fields=People") {
                    // The participants lookup for films.
                    ("200 OK", r#"{"Items":[{"Id":"mv1","People":[{"Name":"Al Pacino","Type":"Actor"},{"Name":"Michael Mann","Type":"Director"}]}]}"#.to_string())
                } else if line.contains("StartIndex=0") {
                    // The first page is full (PAGE_SIZE would be needed to
                    // force a second); keep it small and let `Limit` decide.
                    (
                        "200 OK",
                        r#"{"TotalRecordCount":3,"Items":[
                          {"Id":"t1","Name":"Ashes","Artists":["Mono"],"Album":"[Unknown Album]","Genres":["Post-Rock"]},
                          {"Id":"t2","Name":"So What","Artists":["Miles Davis"],"AlbumArtist":"Miles Davis",
                           "Album":"Kind of Blue","ProductionYear":1959,"Container":"flac"},
                          {"Id":"mv1","Name":"Heat","Type":"Movie","Container":"mkv","Genres":["Crime"]}]}"#
                            .to_string(),
                    )
                } else {
                    ("200 OK", r#"{"TotalRecordCount":2,"Items":[]}"#.to_string())
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    status,
                    json.len(),
                    json
                );
            }
        });
        base
    }

    #[test]
    fn test_authenticate_returns_the_token_and_refuses_a_wrong_password() {
        let base = fake_server();
        let c = JellyfinClient::authenticate(&format!("{}/", base), "alice", "right").unwrap();
        assert_eq!((c.token(), c.user_id()), ("tok", "u1"));
        let err = JellyfinClient::authenticate(&base, "alice", "wrong").err().unwrap();
        assert!(err.0.contains("refused the sign-in"), "{}", err.0);
    }

    #[test]
    fn test_sync_upserts_items_and_prunes_what_the_server_dropped() {
        let db = Arc::new(Database::new_in_memory().unwrap());
        let base = fake_server();
        let cid = db
            .add_collection("jellyfin", "Jellyfin", None, Some(&base), Some("alice"), Some("tok"), Some("u1"), Some(AUTH_METHOD))
            .unwrap()
            .id;
        // A row from an earlier sync the server no longer has.
        db.upsert_track("gone", "Gone", None, None, None, None, None, None, None, Some(cid), None).unwrap();
        // The film as an earlier version synced it: filed under its director.
        let mann = db.get_or_create_artist("Michael Mann").unwrap();
        db.upsert_track("mv1", "Heat", Some(mann), None, None, None, Some("mkv"), None, None, Some(cid), None).unwrap();

        let client = JellyfinClient::from_stored(&base, "tok", "u1");
        let removed = sync_collection(&db, &client, cid, |_, _| {}).unwrap();
        assert_eq!(removed, 1);

        let tracks = db.get_tracks_for_collection(cid).unwrap();
        assert_eq!(tracks.len(), 3);
        let heat = tracks.iter().find(|t| t.title == "Heat").unwrap();
        assert_eq!(heat.artist_id, None, "a film is no artist's");
        assert_eq!(heat.album_id, None, "nor an album's");
        assert!(db.find_artist_by_name("Michael Mann").unwrap().is_none(), "the director's old artist row is gone");
        let tags: Vec<String> = db.get_tags_for_track(heat.id).unwrap().into_iter().map(|t| t.name).collect();
        for name in ["Crime", "Michael Mann", "Al Pacino"] {
            assert!(tags.contains(&name.to_string()), "{name} missing from {tags:?}");
        }
        assert_eq!(heat.format.as_deref(), Some("mkv"));
        assert_eq!(heat.media_type, "video", "named by the item type");
        let ashes = tracks.iter().find(|t| t.title == "Ashes").unwrap();
        assert_eq!(ashes.album_id, None, "[Unknown Album] is no album");
        assert_eq!(ashes.artist_name.as_deref(), Some("Mono"));
        let so_what = tracks.iter().find(|t| t.title == "So What").unwrap();
        assert_eq!(so_what.album_title.as_deref(), Some("Kind of Blue"));
        assert_eq!(so_what.format.as_deref(), Some("flac"));
        let host = base.trim_start_matches("http://");
        assert_eq!(so_what.path, format!("jellyfin://{}/t2", host), "PATH_EXPR builds the jellyfin:// location");
    }

    #[test]
    fn test_an_answer_without_items_fails_the_sync_without_pruning() {
        let db = Arc::new(Database::new_in_memory().unwrap());
        let base = fake_server();
        let cid = db
            .add_collection("jellyfin", "Jellyfin", None, Some(&base), Some("alice"), Some("noitems"), Some("u1"), Some(AUTH_METHOD))
            .unwrap()
            .id;
        db.upsert_track("t1", "Ashes", None, None, None, None, None, None, None, Some(cid), None).unwrap();
        let client = JellyfinClient::from_stored(&base, "noitems", "u1");
        assert!(sync_collection(&db, &client, cid, |_, _| {}).is_err());
        assert_eq!(db.get_tracks_for_collection(cid).unwrap().len(), 1, "an empty-looking page must not prune");
    }

    #[test]
    fn test_a_revoked_token_fails_the_sync_without_pruning() {
        let db = Arc::new(Database::new_in_memory().unwrap());
        let base = fake_server();
        let cid = db
            .add_collection("jellyfin", "Jellyfin", None, Some(&base), Some("alice"), Some("old"), Some("u1"), Some(AUTH_METHOD))
            .unwrap()
            .id;
        db.upsert_track("t1", "Ashes", None, None, None, None, None, None, None, Some(cid), None).unwrap();
        let client = JellyfinClient::from_stored(&base, "old", "u1");
        assert!(sync_collection(&db, &client, cid, |_, _| {}).is_err());
        assert_eq!(db.get_tracks_for_collection(cid).unwrap().len(), 1, "nothing pruned on a failed sync");
    }
}
