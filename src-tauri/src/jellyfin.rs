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

use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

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
/// Items per page. Jellyfin answers 500 audio items with full fields in well
/// under a second on a modest server; larger pages only add memory.
const PAGE_SIZE: u32 = 500;
/// Fields beyond the defaults that the sync reads.
const ITEM_FIELDS: &str = "Genres,DateCreated,MediaSources,ParentId";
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
}

/// One audio item from `/Items`, reduced to what the sync stores.
#[derive(Debug, Clone, PartialEq)]
pub struct JellyfinTrack {
    pub id: String,
    /// A video item (movie, music video, home video) rather than a song.
    /// Decides the stored container — the app tells video from audio by
    /// `tracks.format` — and so the stream endpoint (`/Videos/` vs `/Audio/`).
    pub is_video: bool,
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

/// The container to store as a video item's `tracks.format`: one the app
/// knows as video (`scanner::VIDEO_EXTENSIONS`). ffprobe's names are mapped
/// (`matroska` → `mkv`); a video whose container names nothing the app knows
/// is stored as `mp4` so it still plays as video — what decides how it plays
/// is mpv, which reads the stream itself.
pub(crate) fn video_container(raw: Option<&str>) -> String {
    let entries: Vec<String> = raw
        .unwrap_or("")
        .split(',')
        .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
        .map(|e| if e == "matroska" { "mkv".to_string() } else { e })
        .filter(|e| !e.is_empty())
        .collect();
    // In ffprobe's MP4 list ("mov,mp4,m4a,…") `mp4` is the truer name.
    if entries.iter().any(|e| e == "mp4") {
        return "mp4".to_string();
    }
    entries
        .into_iter()
        .find(|e| crate::scanner::VIDEO_EXTENSIONS.contains(&e.as_str()))
        .unwrap_or_else(|| "mp4".to_string())
}

/// Whether a stored `tracks.format` is a video container.
pub(crate) fn is_video_format(format: Option<&str>) -> bool {
    format.is_some_and(|f| crate::scanner::VIDEO_EXTENSIONS.contains(&f.to_ascii_lowercase().as_str()))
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
        Some(video_container(raw_container.as_deref()))
    } else {
        raw_container.as_deref().and_then(audio_container)
    };
    Some(JellyfinTrack {
        is_video,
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
        Ok(Self { base_url, token: token.to_string(), user_id: user_id.to_string() })
    }

    /// A client from a stored token + user id. No network.
    pub fn from_stored(url: &str, token: &str, user_id: &str) -> Self {
        Self {
            base_url: url.trim_end_matches('/').to_string(),
            token: token.to_string(),
            user_id: user_id.to_string(),
        }
    }

    pub fn token(&self) -> &str {
        &self.token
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
                "{}/Items/{}/Images/Primary?maxWidth={}&quality=90&tag={}&ApiKey={}",
                self.base_url,
                urlencoding::encode(&id),
                max_width,
                urlencoding::encode(&tag),
                urlencoding::encode(&self.token)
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

    /// GET an image (`path` + `query`, `ApiKey` added) and return its bytes;
    /// anything but an image answer is an error. The URL carries the token, so
    /// nothing here logs it.
    fn get_image(&self, path: &str, query: &str, timeout: Duration) -> Result<Vec<u8>, JellyfinError> {
        let url = format!(
            "{}{}?{}{}ApiKey={}",
            self.base_url,
            path,
            query,
            if query.is_empty() { "" } else { "&" },
            urlencoding::encode(&self.token)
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
            "{}/Audio/{}/stream.{}?audioCodec={}&audioBitRate={}&ApiKey={}",
            self.base_url,
            urlencoding::encode(item_id),
            container,
            codec,
            bitrate,
            urlencoding::encode(&self.token)
        )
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
    /// credential.**
    pub fn stream_url_for(&self, item_id: &str, video: bool) -> String {
        if video {
            return format!(
                "{}/Videos/{}/stream?static=true&ApiKey={}",
                self.base_url,
                urlencoding::encode(item_id),
                urlencoding::encode(&self.token)
            );
        }
        format!(
            "{}/Audio/{}/stream?static=true&ApiKey={}",
            self.base_url,
            urlencoding::encode(item_id),
            urlencoding::encode(&self.token)
        )
    }
}

/// Mirror the user's Jellyfin audio library into `collection_id`: upsert every
/// item, then prune rows the server no longer has. Returns the number pruned.
/// `progress_callback(synced, total)` counts tracks.
pub fn sync_collection(
    db: &Arc<Database>,
    client: &JellyfinClient,
    collection_id: i64,
    progress_callback: impl Fn(u64, u64) + Send,
) -> Result<u64, String> {
    let start = std::time::Instant::now();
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
        for track in &tracks {
            seen_paths.insert(track.id.clone());

            let track_artist = track.artists.first().map(String::as_str);
            let track_artist_id = artist_id_for(db, track_artist);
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
        assert_eq!(movie.container.as_deref(), Some("mkv"));
        assert!(movie.artists.is_empty());
        let mv = parse_track(&json!({ "Id": "v", "Type": "MusicVideo", "Container": "mov,mp4,m4a,3gp,3g2,mj2" })).unwrap();
        assert_eq!(mv.container.as_deref(), Some("mp4"), "an MP4 video stays video, never m4a");
        let song = parse_track(&json!({ "Id": "s", "Type": "Audio", "Container": "mov,mp4,m4a" })).unwrap();
        assert!(!song.is_video);
        assert_eq!(song.container.as_deref(), Some("m4a"));
        assert_eq!(video_container(Some("matroska,webm")), "mkv");
        assert_eq!(video_container(None), "mp4");
        assert!(is_video_format(Some("MKV")) && !is_video_format(Some("flac")) && !is_video_format(None));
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
                } else if line.contains("StartIndex=0") {
                    // The first page is full (PAGE_SIZE would be needed to
                    // force a second); keep it small and let `Limit` decide.
                    (
                        "200 OK",
                        r#"{"TotalRecordCount":2,"Items":[
                          {"Id":"t1","Name":"Ashes","Artists":["Mono"],"Album":"[Unknown Album]","Genres":["Post-Rock"]},
                          {"Id":"t2","Name":"So What","Artists":["Miles Davis"],"AlbumArtist":"Miles Davis",
                           "Album":"Kind of Blue","ProductionYear":1959,"Container":"flac"}]}"#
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

        let client = JellyfinClient::from_stored(&base, "tok", "u1");
        let removed = sync_collection(&db, &client, cid, |_, _| {}).unwrap();
        assert_eq!(removed, 1);

        let tracks = db.get_tracks_for_collection(cid).unwrap();
        assert_eq!(tracks.len(), 2);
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
