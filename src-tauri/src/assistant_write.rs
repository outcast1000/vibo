//! Write authorization + audit trail for the AI-assistant control API.
//!
//! The control API's bearer token authorizes *reading and driving* the app.
//! Anything that changes the user's files or library metadata additionally
//! requires a **write scope**, booleans the user switches on in
//! Settings → AI control:
//!
//! - `modify_tags`    — write tag/metadata edits into audio files
//! - `manage_files`   — create lyrics/cover files and mixtapes, move/rename
//!   tracks
//! - `downloads`      — download a track's own source into a collection
//! - `plugin_actions` — make a plugin act: invoke a context-menu action,
//!   deliver a deep link, or call an assistant tool the plugin did not
//!   declare `readOnly` (read-only tools need no scope). Plugin code can do
//!   anything the app can, so this is the gate that replaced the MCP
//!   server's old `--tier=full` flag, which only hid tools from the model.
//! - `delete_tracks`  — move local library tracks to the trash (planned
//!   first, applied only with the plan's hash; network-share files, which
//!   have no trash, are refused), or remove plays from the listening history
//!   (planned the same way; there is no undo)
//! - `ui_input`       — click, type and press keys in the app's own window
//!   (`POST /v1/ui/input`). In practice a superset of the others: anything a
//!   person can do by clicking — Save in Bulk Edit, a delete confirmation —
//!   is reachable through it. The AI control settings, the Extensions view
//!   and the consent dialogs (installs, permissions, programs) refuse it, so
//!   it can never grant itself more; see `src/utils/uiInput.ts`.
//!
//! Settings shows these as one **access level** — Off / Low / Full / Custom —
//! rather than six switches. The level is *derived*, never stored: Off is the
//! control API being off (`controlApiEnabled`), Low is every scope off, Full
//! every scope on, Custom anything else (`WriteScopes::access_level`). So this
//! file stays the only authorization, and a refusal can tell the caller
//! exactly what the user has to change (`scope_refusal_message`).
//!
//! Scopes live in `assistant-permissions.json` in the profile dir, owned and
//! read by **Rust** (never the frontend store): the HTTP handlers re-read the
//! file per request and fail closed on anything missing or malformed — the
//! same "the gate is re-checked in Rust, never trusted from the caller"
//! pattern as `write_probe_dump`. Default is everything off.
//!
//! Every applied write is recorded in the normal app log (`log_change`, an
//! `Assistant change [verb]` line), so "what did the assistant change?" is
//! answered by the log tail in Report-a-problem and the assistant's own
//! `logs` tool — while logging is on.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Component, Path, PathBuf};

pub const SCOPES_FILE: &str = "assistant-permissions.json";

// --- Scopes ---

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WriteScopes {
    pub modify_tags: bool,
    pub manage_files: bool,
    pub downloads: bool,
    pub plugin_actions: bool,
    pub delete_tracks: bool,
    pub ui_input: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    ModifyTags,
    ManageFiles,
    Downloads,
    PluginActions,
    DeleteTracks,
    UiInput,
}

impl Scope {
    /// The Settings-facing name, used in error messages so an assistant can
    /// tell the user exactly which switch to flip.
    pub fn label(self) -> &'static str {
        match self {
            Scope::ModifyTags => "Modify tags",
            Scope::ManageFiles => "Manage files",
            Scope::Downloads => "Downloads",
            Scope::PluginActions => "Plugin actions",
            Scope::DeleteTracks => "Delete tracks",
            Scope::UiInput => "Click and type",
        }
    }
}

impl Scope {
    /// The camelCase key of this scope in `writeScopes`.
    pub fn key(self) -> &'static str {
        match self {
            Scope::ModifyTags => "modifyTags",
            Scope::ManageFiles => "manageFiles",
            Scope::Downloads => "downloads",
            Scope::PluginActions => "pluginActions",
            Scope::DeleteTracks => "deleteTracks",
            Scope::UiInput => "uiInput",
        }
    }
}

/// The Settings → AI control level the scopes amount to while the API is on
/// (Off is `controlApiEnabled`, which this file knows nothing about).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AccessLevel {
    Low,
    Full,
    Custom,
}

impl AccessLevel {
    pub fn label(self) -> &'static str {
        match self {
            AccessLevel::Low => "Low",
            AccessLevel::Full => "Full",
            AccessLevel::Custom => "Custom",
        }
    }
}

impl WriteScopes {
    pub const ALL: WriteScopes = WriteScopes {
        modify_tags: true,
        manage_files: true,
        downloads: true,
        plugin_actions: true,
        delete_tracks: true,
        ui_input: true,
    };

    pub fn access_level(&self) -> AccessLevel {
        if *self == WriteScopes::default() {
            AccessLevel::Low
        } else if *self == WriteScopes::ALL {
            AccessLevel::Full
        } else {
            AccessLevel::Custom
        }
    }

    pub fn allows(&self, scope: Scope) -> bool {
        match scope {
            Scope::ModifyTags => self.modify_tags,
            Scope::ManageFiles => self.manage_files,
            Scope::Downloads => self.downloads,
            Scope::PluginActions => self.plugin_actions,
            Scope::DeleteTracks => self.delete_tracks,
            Scope::UiInput => self.ui_input,
        }
    }
}

fn scopes_path(app_dir: &Path) -> PathBuf {
    app_dir.join(SCOPES_FILE)
}

/// Read the scopes, failing closed: no file, unreadable, or unparseable all
/// mean "nothing is allowed". Unknown fields are ignored, missing ones false.
pub fn load_scopes(app_dir: &Path) -> WriteScopes {
    let Ok(contents) = std::fs::read_to_string(scopes_path(app_dir)) else {
        return WriteScopes::default();
    };
    serde_json::from_str(&contents).unwrap_or_default()
}

pub fn save_scopes(app_dir: &Path, scopes: &WriteScopes) -> Result<(), String> {
    let path = scopes_path(app_dir);
    let contents = serde_json::to_string_pretty(scopes).map_err(|e| e.to_string())?;
    std::fs::write(&path, contents)
        .map_err(|e| format!("Failed to write {}: {}", path.display(), e))
}

/// Why a call was refused and what the user has to change, as one sentence a
/// caller can relay as-is. Every scope refusal — the HTTP 403s and the Tauri
/// commands the control API reaches — is worded here.
pub fn scope_refusal_message(scope: Scope, level: AccessLevel) -> String {
    format!(
        "this needs the \"{}\" assistant permission, which the current AI access level ({}) doesn't include — ask the user to set Vibo → Settings → AI control to Full, or to Custom with \"{}\" switched on",
        scope.label(),
        level.label(),
        scope.label()
    )
}

/// The machine-readable half of a refusal, sent as `required` beside `error`
/// in the 403 body.
pub fn scope_refusal_details(scope: Scope, level: AccessLevel) -> Value {
    serde_json::json!({
        "permission": scope.key(),
        "permissionLabel": scope.label(),
        "accessLevel": level,
        "allowedAt": ["full", "custom"],
        "fix": format!("Settings → AI control → Full, or Custom with \"{}\" on", scope.label()),
    })
}

/// `Err(message)` when `scope` is off — for code paths that answer with a
/// plain string (Tauri commands).
pub fn require_scope(app_dir: &Path, scope: Scope) -> Result<(), String> {
    let scopes = load_scopes(app_dir);
    if scopes.allows(scope) {
        Ok(())
    } else {
        Err(scope_refusal_message(scope, scopes.access_level()))
    }
}

// --- Change log ---

/// Record one applied assistant write in the app log: the summary, then one
/// line per file it touched, so "which files did it change?" is answerable
/// from the log alone. Never fails the mutation it records (the mutation
/// already happened).
pub fn log_change(verb: &str, summary: &str, files: &[String]) {
    log::info!("Assistant change [{}]: {}", verb, summary);
    for file in files {
        log::info!("Assistant change [{}]:   file: {}", verb, file);
    }
}

/// `" (replaced — old file in the trash)"` when a write displaced an
/// existing file (`displace_existing`), for the change-log summary.
pub fn replaced_note(value: &Value) -> &'static str {
    if value["replaced"].as_bool() == Some(true) {
        " (replaced an existing file — the old one went to the trash)"
    } else {
        ""
    }
}

// --- Path safety ---

/// Parse a caller-supplied *relative* directory into components, refusing
/// everything that could step outside a root: absolute paths, drive prefixes,
/// `..`, and empty/dot-only input is fine (means "the root itself").
///
/// This is the textual half of the check; `ensure_within_root` is the
/// filesystem half (symlinks). Both run on every assistant file write.
pub fn parse_relative_dir(rel: &str) -> Result<PathBuf, String> {
    let trimmed = rel.trim();
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return Err("path must be relative to the collection root, not absolute".to_string());
    }
    let candidate = Path::new(trimmed);
    let mut out = PathBuf::new();
    for component in candidate.components() {
        match component {
            Component::Normal(part) => {
                let s = part.to_string_lossy();
                // A Windows drive/UNC hiding inside a "normal" component on
                // unix (e.g. "C:") is refused by the colon check below.
                if s.contains(':') {
                    return Err(format!("invalid path segment \"{}\"", s));
                }
                out.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir => {
                return Err("path must not contain \"..\"".to_string());
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err("path must be relative to the collection root, not absolute".to_string());
            }
        }
    }
    Ok(out)
}

/// Verify `candidate` (which need not exist yet) resolves inside `root`,
/// symlinks included: canonicalize the deepest *existing* ancestor of the
/// candidate and require it to start with the canonicalized root. Textual
/// prefix checks alone are defeated by a symlinked subdirectory.
pub fn ensure_within_root(root: &Path, candidate: &Path) -> Result<(), String> {
    let canon_root = root
        .canonicalize()
        .map_err(|e| format!("collection root {} is not accessible: {}", root.display(), e))?;
    let mut probe = candidate.to_path_buf();
    let existing = loop {
        if probe.exists() {
            break probe;
        }
        match probe.parent() {
            Some(p) => probe = p.to_path_buf(),
            None => return Err("destination has no accessible ancestor".to_string()),
        }
    };
    let canon = existing
        .canonicalize()
        .map_err(|e| format!("failed to resolve {}: {}", existing.display(), e))?;
    if !canon.starts_with(&canon_root) {
        return Err("destination escapes the collection root".to_string());
    }
    Ok(())
}

/// A filename for a file the assistant creates: no separators, no traversal,
/// no leading dot, bounded length. (Track *moves* keep or sanitize names via
/// the downloader's `sanitize_filename`; this guards created sidecar files.)
pub fn validate_filename(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 255 {
        return Err("invalid filename length".to_string());
    }
    if name.starts_with('.') {
        return Err("filename must not start with a dot".to_string());
    }
    if name.contains('/') || name.contains('\\') || name.contains(':') || name.contains("..") {
        return Err("filename must not contain path separators".to_string());
    }
    Ok(())
}

// --- Operations ---
//
// Plain functions over `&Database` + paths, so the control-API handlers stay
// thin (scope check → spawn_blocking → audit) and everything here is
// unit-testable without axum or a webview.

use crate::db::Database;
use crate::models::{is_network_path, TrackQuery};
use sha2::{Digest, Sha256};
use std::sync::Arc;

const MAX_LYRICS_BYTES: usize = 200_000;
const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_MOVES: usize = 50;
pub const MAX_TAG_TRACKS: usize = 100;

/// Send an existing file out of the way before an explicit overwrite: trash
/// for local paths, plain remove for network shares (no recycle bin there —
/// same split as `delete_tracks`). Refuses to proceed when neither works, so
/// an overwrite can never silently clobber without the old file being
/// recoverable (locally) or the failure being visible.
fn displace_existing(path: &Path) -> Result<(), String> {
    let as_str = path.to_string_lossy();
    if is_network_path(&as_str) {
        std::fs::remove_file(path).map_err(|e| format!("failed to remove {}: {}", path.display(), e))
    } else {
        trash::delete(path).map_err(|e| format!("failed to move {} to trash: {}", path.display(), e))
    }
}

fn local_file_of(track: &crate::models::Track) -> Result<PathBuf, String> {
    let Some(p) = track.filesystem_path() else {
        return Err(format!(
            "track {} (\"{}\") is not a local file — its source is {}",
            track.id,
            track.title,
            track.path.split("://").next().unwrap_or("unknown")
        ));
    };
    let path = PathBuf::from(p);
    if !path.exists() {
        return Err(format!("track file {} does not exist on disk", path.display()));
    }
    Ok(path)
}

/// Join relative components with `/` regardless of platform — this is the
/// string stored in `tracks.path`, which `PATH_EXPR` concatenates with `/`.
fn rel_to_string(p: &Path) -> String {
    p.components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join("/")
}

// --- Lyrics files ---

pub fn write_lyrics_file(
    db: &Database,
    track_id: i64,
    content: &str,
    kind: &str,
    overwrite: bool,
) -> Result<Value, String> {
    if content.trim().is_empty() {
        return Err("content must not be empty".to_string());
    }
    if content.len() > MAX_LYRICS_BYTES {
        return Err(format!("content exceeds the {} KB limit", MAX_LYRICS_BYTES / 1000));
    }
    let ext = match kind {
        "synced" => "lrc",
        "plain" => "txt",
        "auto" | "" => {
            if crate::local_lyrics::is_synced_lyrics(content) { "lrc" } else { "txt" }
        }
        other => return Err(format!("kind must be auto|synced|plain, got \"{}\"", other)),
    };
    let track = db.get_track_by_id(track_id).map_err(|e| format!("track {}: {}", track_id, e))?;
    let audio_path = local_file_of(&track)?;
    let stem = audio_path
        .file_stem()
        .ok_or_else(|| "track file has no name".to_string())?;
    let dest = audio_path.with_file_name(format!("{}.{}", stem.to_string_lossy(), ext));

    let replaced = dest.exists();
    if replaced {
        if !overwrite {
            return Err(format!(
                "{} already exists — pass overwrite=true to replace it (the old file goes to the trash)",
                dest.display()
            ));
        }
        displace_existing(&dest)?;
    }
    std::fs::write(&dest, content).map_err(|e| format!("failed to write {}: {}", dest.display(), e))?;
    // A library track's lyrics are read from what the scan stored, so record
    // the new file there (as the in-app editor does) — otherwise it would stay
    // invisible until a Full Rescan. This also drops the song's stale cached
    // copy. `shownFrom` is what the track's files now answer: tag lyrics come
    // first, and synced beats plain, so it need not be the file just written.
    let now = crate::local_lyrics::probe_local_lyrics(&audio_path);
    if let Err(e) = db.set_track_lyrics(track_id, now.as_ref().map(|l| (l.text.as_str(), l.source))) {
        log::warn!("Wrote {} but couldn't record it as the track's lyrics: {}", dest.display(), e);
    }
    Ok(serde_json::json!({
        "path": dest.to_string_lossy(),
        "kind": if ext == "lrc" { "synced" } else { "plain" },
        "bytes": content.len(),
        "replaced": replaced,
        "shownFrom": now.as_ref().map(|l| l.source),
        "note": "the next lyrics lookup for this track shows what its files now hold (shownFrom); a synced copy another provider saved for the song still outranks it — fetch with pluginId=core:local-lyrics to replace that",
    }))
}

// --- Album cover files ---

pub fn write_album_cover(
    db: &Database,
    app_dir: &Path,
    album_id: i64,
    url: Option<&str>,
    from_cache: bool,
    overwrite: bool,
) -> Result<Value, String> {
    let album = db
        .get_album_by_id(album_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("no album with id {}", album_id))?;

    // Destination: the directory holding most of the album's local files —
    // the same sidecar location the core:folder image provider reads.
    let opts = TrackQuery { album_id: Some(album_id), ..Default::default() };
    let tracks = db.get_tracks(&opts).map_err(|e| e.to_string())?;
    let mut dir_counts: Vec<(PathBuf, usize)> = Vec::new();
    for t in &tracks {
        let Some(p) = t.filesystem_path() else { continue };
        let Some(parent) = Path::new(p).parent() else { continue };
        match dir_counts.iter_mut().find(|(d, _)| d == parent) {
            Some((_, n)) => *n += 1,
            None => dir_counts.push((parent.to_path_buf(), 1)),
        }
    }
    let Some((dest_dir, _)) = dir_counts.iter().max_by_key(|(_, n)| *n) else {
        return Err("this album has no local files to put a cover next to".to_string());
    };
    if !dest_dir.exists() {
        return Err(format!("album folder {} does not exist", dest_dir.display()));
    }

    // Source bytes: a URL the app fetches itself, or the already-cached
    // entity image. Never caller-supplied raw bytes.
    let bytes: Vec<u8> = if from_cache {
        let slug = crate::entity_image::entity_image_slug("album", &album.title, album.artist_name.as_deref());
        let Some(cached) = crate::entity_image::get_image_path(app_dir, "album", &slug) else {
            return Err("no cached image for this album — resolve one first (POST /v1/images/album), or pass url".to_string());
        };
        std::fs::read(&cached).map_err(|e| format!("failed to read cached image: {}", e))?
    } else {
        let Some(url) = url else {
            return Err("pass url (http/https) or fromCache=true".to_string());
        };
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err("url must be http(s)".to_string());
        }
        let client = crate::image_provider::http_client()?;
        let resp = client.get(url).send().map_err(|e| format!("fetch failed: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("fetch failed: HTTP {}", resp.status()));
        }
        if let Some(len) = resp.content_length() {
            if len > MAX_IMAGE_BYTES as u64 {
                return Err("image exceeds the 10 MB limit".to_string());
            }
        }
        let body = resp.bytes().map_err(|e| format!("fetch failed: {}", e))?;
        if body.len() > MAX_IMAGE_BYTES {
            return Err("image exceeds the 10 MB limit".to_string());
        }
        body.to_vec()
    };

    let Some(ext) = crate::commands::sniff_image_ext(&bytes) else {
        return Err("the fetched data is not a recognized image (png/jpg/gif/webp)".to_string());
    };

    // Any existing cover.* counts as a conflict, not just the same extension.
    let existing: Vec<PathBuf> = ["jpg", "jpeg", "png", "webp", "gif"]
        .iter()
        .map(|e| dest_dir.join(format!("cover.{}", e)))
        .filter(|p| p.exists())
        .collect();
    if !existing.is_empty() && !overwrite {
        return Err(format!(
            "{} already exists — pass overwrite=true to replace it (the old file goes to the trash)",
            existing[0].display()
        ));
    }
    for old in &existing {
        displace_existing(old)?;
    }

    let dest = dest_dir.join(format!("cover.{}", ext));
    std::fs::write(&dest, &bytes).map_err(|e| format!("failed to write {}: {}", dest.display(), e))?;
    Ok(serde_json::json!({
        "path": dest.to_string_lossy(),
        "bytes": bytes.len(),
        "replaced": !existing.is_empty(),
        "note": "the folder image provider discovers cover.* — re-resolve the album image (POST /v1/images/album) to refresh the app's cache",
    }))
}

// --- File moves ---

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveRequest {
    pub track_id: i64,
    /// New directory, relative to the track's own collection root. Omitted =
    /// keep the current directory (a pure rename).
    pub to_dir: Option<String>,
    /// New filename (extension must not change). Omitted = keep the name.
    pub new_name: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedMove {
    pub track_id: i64,
    pub title: String,
    pub from: String,
    pub to: String,
    #[serde(skip)]
    pub to_rel: String,
}

/// Validate every requested move against the DB and the filesystem and return
/// the exact rename list plus its hash. Nothing is touched. Errors are
/// all-or-nothing: one bad move fails the whole plan, because a partial plan
/// silently reordering a library is worse than asking the caller to fix it.
pub fn plan_moves(db: &Database, moves: &[MoveRequest]) -> Result<(Vec<PlannedMove>, String), String> {
    if moves.is_empty() {
        return Err("moves must not be empty".to_string());
    }
    if moves.len() > MAX_MOVES {
        return Err(format!("at most {} moves per call", MAX_MOVES));
    }
    let mut plan: Vec<PlannedMove> = Vec::with_capacity(moves.len());
    for m in moves {
        let track = db.get_track_by_id(m.track_id).map_err(|e| format!("track {}: {}", m.track_id, e))?;
        let src = local_file_of(&track)?;
        let Some(collection_id) = track.collection_id else {
            return Err(format!("track {} belongs to no collection", m.track_id));
        };
        let collection = db.get_collection_by_id(collection_id).map_err(|e| e.to_string())?;
        if collection.kind != "local" {
            return Err(format!(
                "track {} is in a {} collection — only local collections can be reorganized",
                m.track_id, collection.kind
            ));
        }
        let Some(root_str) = collection.path.as_deref() else {
            return Err(format!("collection \"{}\" has no root path", collection.name));
        };
        let root = Path::new(root_str);
        let cur_rel = src
            .strip_prefix(root)
            .map_err(|_| format!("track {} sits outside its collection root {}", m.track_id, root.display()))?;

        let dest_dir_rel = match m.to_dir.as_deref() {
            Some(d) => parse_relative_dir(d)?,
            None => cur_rel.parent().map(|p| p.to_path_buf()).unwrap_or_default(),
        };
        let name = match m.new_name.as_deref() {
            Some(n) => {
                validate_filename(n)?;
                let old_ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                let new_ext = Path::new(n).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                if old_ext != new_ext {
                    return Err(format!(
                        "renaming \"{}\" must keep the .{} extension (got \"{}\")",
                        track.title, old_ext, n
                    ));
                }
                n.to_string()
            }
            None => src
                .file_name()
                .map(|f| f.to_string_lossy().to_string())
                .ok_or_else(|| "track file has no name".to_string())?,
        };

        let dest = root.join(&dest_dir_rel).join(&name);
        ensure_within_root(root, &dest)?;
        if dest == src {
            return Err(format!("move for track {} is a no-op (same source and destination)", m.track_id));
        }
        if dest.exists() {
            return Err(format!("{} already exists — moves never overwrite", dest.display()));
        }
        if plan.iter().any(|p| p.to == dest.to_string_lossy()) {
            return Err(format!("two moves target the same destination {}", dest.display()));
        }
        plan.push(PlannedMove {
            track_id: m.track_id,
            title: track.title.clone(),
            from: src.to_string_lossy().to_string(),
            to: dest.to_string_lossy().to_string(),
            to_rel: rel_to_string(&dest_dir_rel.join(&name)),
        });
    }
    let hash = plan_hash(&plan);
    Ok((plan, hash))
}

pub fn plan_hash(plan: &[PlannedMove]) -> String {
    let triples: Vec<(i64, &str, &str)> =
        plan.iter().map(|p| (p.track_id, p.from.as_str(), p.to.as_str())).collect();
    let encoded = serde_json::to_string(&triples).unwrap_or_default();
    let digest = Sha256::digest(encoded.as_bytes());
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

/// Execute a verified plan. Each move is individually atomic: rename first,
/// then re-point the DB row; a DB failure renames the file back. Partial
/// outcomes are reported honestly rather than rolled back wholesale.
pub fn apply_moves(db: &Database, plan: &[PlannedMove]) -> Value {
    let mut moved = Vec::new();
    let mut failed = Vec::new();
    for p in plan {
        let from = Path::new(&p.from);
        let to = Path::new(&p.to);
        let result: Result<(), String> = (|| {
            if let Some(parent) = to.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("failed to create {}: {}", parent.display(), e))?;
            }
            if to.exists() {
                return Err("destination appeared since the plan was made".to_string());
            }
            std::fs::rename(from, to).map_err(|e| format!("rename failed: {}", e))?;
            // `to_rel` is `/`-joined (it is what the plan shows); the row takes
            // the scanner's form, or the next scan adds the file a second time.
            if let Err(e) = db.update_track_path(p.track_id, &crate::scanner::native_relative_path(&p.to_rel)) {
                // Put the file back so disk and DB never disagree.
                let restore = std::fs::rename(to, from);
                return Err(match restore {
                    Ok(_) => format!("database update failed (file restored): {}", e),
                    Err(re) => format!("database update failed AND restore failed ({}): {}", re, e),
                });
            }
            Ok(())
        })();
        match result {
            Ok(_) => moved.push(serde_json::json!({ "trackId": p.track_id, "from": p.from, "to": p.to })),
            Err(e) => failed.push(serde_json::json!({ "trackId": p.track_id, "title": p.title, "error": e })),
        }
    }
    serde_json::json!({
        "applied": true,
        "moved": moved,
        "failed": failed,
        "note": "live queue entries and .m3u playlist files still hold the old paths; library playlists (by id) follow automatically",
    })
}

// --- Track deletion ---

pub const MAX_DELETES: usize = 200;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedDelete {
    pub track_id: i64,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub file: String,
    /// The file is already gone; applying only removes the stale library row
    /// (the app's delete skips the trash for a missing file).
    pub file_missing: bool,
}

/// Validate a deletion against the DB and return the exact list plus its
/// hash. Nothing is touched. All-or-nothing like `plan_moves`: an id that is
/// unknown, remote, or on a network share fails the whole plan, so what the
/// user approved is exactly what gets deleted. A row whose file is already
/// gone is planned with `file_missing` (applying just drops the stale row)
/// rather than failing the plan. Network shares are refused
/// because they have no trash — the app's own delete always confirms those,
/// and an API caller has no way to show that warning.
pub fn plan_deletes(db: &Database, track_ids: &[i64]) -> Result<(Vec<PlannedDelete>, String), String> {
    if track_ids.is_empty() {
        return Err("trackIds must not be empty".to_string());
    }
    if track_ids.len() > MAX_DELETES {
        return Err(format!("at most {} tracks per call", MAX_DELETES));
    }
    let mut seen = std::collections::HashSet::new();
    let mut plan = Vec::with_capacity(track_ids.len());
    for &id in track_ids {
        if !seen.insert(id) {
            return Err(format!("track {} is listed twice", id));
        }
        let track = db.get_track_by_id(id).map_err(|e| format!("track {}: {}", id, e))?;
        let Some(file_str) = track.filesystem_path().map(|p| p.to_string()) else {
            return Err(format!(
                "track {} (\"{}\") is not a local file — its source is {}",
                id,
                track.title,
                track.path.split("://").next().unwrap_or("unknown")
            ));
        };
        if crate::models::is_network_path(&file_str) {
            return Err(format!(
                "track {} (\"{}\") is on a network share, which has no trash — delete it from the app instead",
                id, track.title
            ));
        }
        plan.push(PlannedDelete {
            track_id: id,
            title: track.title.clone(),
            artist: track.artist_name.clone(),
            album: track.album_title.clone(),
            file_missing: !Path::new(&file_str).exists(),
            file: file_str,
        });
    }
    let hash = delete_plan_hash(&plan);
    Ok((plan, hash))
}

pub fn delete_plan_hash(plan: &[PlannedDelete]) -> String {
    let pairs: Vec<(i64, &str, bool)> =
        plan.iter().map(|p| (p.track_id, p.file.as_str(), p.file_missing)).collect();
    let encoded = serde_json::to_string(&pairs).unwrap_or_default();
    let digest = Sha256::digest(encoded.as_bytes());
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

// --- History play deletion ---

pub const MAX_PLAY_DELETES: usize = 500;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedPlayDelete {
    pub play_id: i64,
    pub title: String,
    pub artist: Option<String>,
    /// Unix seconds.
    pub played_at: i64,
}

/// The exact plays a deletion would remove, plus their hash. Nothing is
/// touched. All-or-nothing like `plan_deletes`: an unknown id fails the plan.
/// The hash covers the names and time as well as the ids, so an id that names
/// a different play by the time it is applied doesn't match.
pub fn plan_play_deletes(db: &Database, play_ids: &[i64]) -> Result<(Vec<PlannedPlayDelete>, String), String> {
    if play_ids.is_empty() {
        return Err("playIds must not be empty".to_string());
    }
    if play_ids.len() > MAX_PLAY_DELETES {
        return Err(format!("at most {} plays per call", MAX_PLAY_DELETES));
    }
    let mut seen = std::collections::HashSet::new();
    if let Some(id) = play_ids.iter().find(|id| !seen.insert(**id)) {
        return Err(format!("play {} is listed twice", id));
    }
    let plays = db.get_history_plays_by_ids(play_ids).map_err(|e| e.to_string())?;
    if plays.len() != play_ids.len() {
        let missing = play_ids.iter().find(|id| !plays.iter().any(|p| p.id == **id));
        return Err(format!(
            "play {} is not in the history — playIds are history_plays ids (GET /v1/history?kind=recent), not track ids",
            missing.copied().unwrap_or_default()
        ));
    }
    let plan: Vec<PlannedPlayDelete> = plays
        .into_iter()
        .map(|p| PlannedPlayDelete { play_id: p.id, title: p.display_title, artist: p.display_artist, played_at: p.played_at })
        .collect();
    let encoded = serde_json::to_string(&plan).map_err(|e| e.to_string())?;
    let hash = Sha256::digest(encoded.as_bytes()).iter().map(|b| format!("{:02x}", b)).collect();
    Ok((plan, hash))
}

// --- Importing likes and plays ---

/// Items per `POST /v1/likes/import` / `POST /v1/history/import` call.
pub const MAX_IMPORT_ITEMS: usize = 500;
/// An imported play this close to a play the song already has is the same
/// play (Vibo's own scrobble, stamped when it counted, vs. the start time the
/// other service kept) — the window the Community plugin matches by too.
pub const IMPORT_PLAY_NEAR_SECS: i64 = 300;
/// How far past this machine's clock a time may be before it counts as "in
/// the future" — room for the other device's clock, not for milliseconds.
const IMPORT_CLOCK_SLACK_SECS: i64 = 300;

/// One play to add to the history (`POST /v1/history/import`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayImport {
    pub title: String,
    pub artist_name: String,
    /// Unix seconds.
    pub played_at: i64,
}

/// The `items` array of an import body: present, a non-empty array of
/// objects, at most [`MAX_IMPORT_ITEMS`].
fn import_items(body: &Value) -> Result<&Vec<Value>, String> {
    let items = body
        .get("items")
        .and_then(Value::as_array)
        .ok_or("items must be an array of objects")?;
    if items.is_empty() {
        return Err("items must not be empty".to_string());
    }
    if items.len() > MAX_IMPORT_ITEMS {
        return Err(format!(
            "at most {} items per call — send the rest in another call (re-sending items is safe)",
            MAX_IMPORT_ITEMS
        ));
    }
    if let Some(i) = items.iter().position(|v| !v.is_object()) {
        return Err(format!("items[{}] must be an object", i));
    }
    Ok(items)
}

/// A required name, trimmed. `null`, missing, non-string or blank is refused.
fn import_name(item: &Value, i: usize, key: &str) -> Result<String, String> {
    match item.get(key).and_then(Value::as_str).map(str::trim) {
        Some(v) if !v.is_empty() => Ok(v.to_string()),
        _ => Err(format!("items[{}].{} must be a non-empty string", i, key)),
    }
}

/// A unix-seconds time: a positive whole number, not in the future (a
/// milliseconds value lands thousands of years ahead, so it is caught here).
fn import_time(item: &Value, i: usize, key: &str, now: i64) -> Result<Option<i64>, String> {
    let Some(v) = item.get(key).filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let secs = v
        .as_i64()
        .filter(|s| *s > 0)
        .ok_or_else(|| format!("items[{}].{} must be unix seconds (a positive whole number)", i, key))?;
    if secs > now + IMPORT_CLOCK_SLACK_SECS {
        return Err(format!(
            "items[{}].{} is in the future — it must be unix seconds, not milliseconds",
            i, key
        ));
    }
    Ok(Some(secs))
}

/// Check a `POST /v1/likes/import` body. All or nothing: the first bad item
/// refuses the call, named by its index. `liked` is 1 (default) or -1.
pub fn parse_like_imports(body: &Value, now: i64) -> Result<Vec<crate::db::likes::TrackLikeImport>, String> {
    import_items(body)?
        .iter()
        .enumerate()
        .map(|(i, item)| {
            let liked = match item.get("liked").filter(|v| !v.is_null()) {
                None => 1,
                Some(v) => match v.as_i64() {
                    Some(1) => 1,
                    Some(-1) => -1,
                    _ => return Err(format!("items[{}].liked must be 1 (liked) or -1 (disliked)", i)),
                },
            };
            Ok(crate::db::likes::TrackLikeImport {
                title: import_name(item, i, "title")?,
                artist_name: Some(import_name(item, i, "artistName")?),
                liked,
                updated_at: import_time(item, i, "updatedAt", now)?,
            })
        })
        .collect()
}

/// Check a `POST /v1/history/import` body. All or nothing, like
/// [`parse_like_imports`]; `playedAt` is required.
pub fn parse_play_imports(body: &Value, now: i64) -> Result<Vec<PlayImport>, String> {
    import_items(body)?
        .iter()
        .enumerate()
        .map(|(i, item)| {
            Ok(PlayImport {
                title: import_name(item, i, "title")?,
                artist_name: import_name(item, i, "artistName")?,
                played_at: import_time(item, i, "playedAt", now)?
                    .ok_or_else(|| format!("items[{}].playedAt is required (unix seconds)", i))?,
            })
        })
        .collect()
}

// --- Source-faithful download ---

/// Where the bytes of a landing download come from.
pub enum DownloadSource {
    /// A URL this side fetches itself (subsonic stream/download URL, direct
    /// http(s) source, or a plugin-resolved URL), with optional headers.
    Url(String, Option<std::collections::HashMap<String, String>>),
    /// A file already on disk — a plugin resolve that performed its own fetch
    /// (yt-dlp downloads + merges into a temp file and reports its path). The
    /// file is MOVED into the collection, so the temp copy doesn't linger.
    LocalFile(PathBuf),
    /// A file already on disk that stays where it is — the in-app replace
    /// (`api.library.replaceTrackFile`) stages a COPY, so declining the
    /// Replace dialog leaves the plugin's download untouched.
    CopyOf(PathBuf),
}

/// Tag metadata a plugin resolve reported (`DownloadResolveResult.metadata`) —
/// written into the landed file best-effort, exactly as `download_to_path`
/// does for the modal (a raw yt-dlp download carries no tags otherwise).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LandTags {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub track_number: Option<u32>,
    pub year: Option<i32>,
    pub genre: Option<String>,
    pub cover_url: Option<String>,
}

/// Fetch or move a download's bytes into `temp` (a hidden name beside their
/// destination). A local source is MOVED — a plugin's temp output shouldn't
/// linger — falling back to copy + remove across volumes.
fn fetch_into(source: &DownloadSource, temp: &Path, cancel: Option<&std::sync::atomic::AtomicBool>) -> Result<(), String> {
    match source {
        DownloadSource::Url(url, headers) => {
            if let Err(e) = crate::downloader::download_file(url, headers.as_ref(), temp, cancel, None) {
                let _ = std::fs::remove_file(temp);
                return Err(format!("download failed: {}", e));
            }
        }
        DownloadSource::LocalFile(path) => {
            if !path.is_file() {
                return Err(format!("resolved file {} does not exist", path.display()));
            }
            // Same-volume rename first; a plugin's temp dir can sit on another
            // volume, where rename fails and a copy is the only way over.
            if std::fs::rename(path, temp).is_err() {
                std::fs::copy(path, temp).map_err(|e| {
                    let _ = std::fs::remove_file(temp);
                    format!("failed to copy resolved file into the collection: {}", e)
                })?;
                let _ = std::fs::remove_file(path);
            }
        }
        DownloadSource::CopyOf(path) => {
            if !path.is_file() {
                return Err(format!("file {} does not exist", path.display()));
            }
            std::fs::copy(path, temp).map_err(|e| {
                let _ = std::fs::remove_file(temp);
                format!("failed to copy {} beside the library file: {}", path.display(), e)
            })?;
        }
    }
    Ok(())
}

/// Settle a fetched file's extension: the hint (or the local source's own),
/// else sniff the bytes, else mp3.
fn settle_ext(named_ext: String, source: &DownloadSource, temp: &Path) -> String {
    let file_ext = if named_ext.is_empty() {
        match source {
            DownloadSource::LocalFile(path) | DownloadSource::CopyOf(path) => {
                path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
            }
            DownloadSource::Url(..) => String::new(),
        }
    } else {
        named_ext
    };
    if !file_ext.is_empty() {
        return file_ext;
    }
    let mut head = [0u8; 16];
    let read = std::fs::File::open(temp)
        .and_then(|mut f| std::io::Read::read(&mut f, &mut head))
        .unwrap_or(0);
    crate::downloader::sniff_media_ext(&head[..read], false).unwrap_or("mp3").to_string()
}

/// Land one download into a local collection: validate the destination
/// (root-relative, symlink-checked), fetch/move the bytes, name the file
/// `Artist - Title.ext`, refuse conflicts outright, and index the result so it
/// becomes a library row. The shared tail of every assistant download —
/// source-faithful and plugin-resolved alike.
/// `<collection root>/<subdir>` for a file the assistant creates: the
/// collection must be an enabled local folder and the subdir must stay inside
/// it (validated + symlink-checked). Not created here. Returns the root too.
fn collection_dest_dir(db: &Arc<Database>, collection_id: i64, subdir: &str) -> Result<(String, PathBuf), String> {
    let collection = db.get_collection_by_id(collection_id).map_err(|e| e.to_string())?;
    if collection.kind != "local" || collection.path.is_none() {
        return Err(format!("collection \"{}\" is not a local folder", collection.name));
    }
    if !collection.enabled {
        return Err(format!("collection \"{}\" is disabled", collection.name));
    }
    let root_str = collection.path.clone().unwrap();
    let root = Path::new(&root_str);
    let dest_dir = root.join(parse_relative_dir(subdir)?);
    ensure_within_root(root, &dest_dir)?;
    Ok((root_str, dest_dir))
}

/// What names a landed download and decides its folders under the
/// destination (`downloader::download_relative_path`).
pub struct LandName<'a> {
    pub artist: &'a str,
    pub title: &'a str,
    pub album: Option<&'a str>,
    pub track_number: Option<u32>,
}

/// The layout an assistant download lands in: the user's own
/// `downloadFolderLayout` (the Save to menu's choice, read from the profile
/// store) when the caller named no subdir, flat inside a subdir it did name.
/// Unset reads as Artist › Album, the modal's default.
pub fn assistant_download_layout(app_dir: &Path, subdir: &str) -> crate::downloader::DownloadLayout {
    use crate::downloader::DownloadLayout;
    if !subdir.trim().is_empty() {
        return DownloadLayout::Flat;
    }
    let stored = std::fs::read_to_string(app_dir.join("app-state.json"))
        .ok()
        .and_then(|c| serde_json::from_str::<Value>(&c).ok())
        .and_then(|j| j.get("downloadFolderLayout").and_then(|v| v.as_str()).map(str::to_string));
    DownloadLayout::parse(Some(stored.as_deref().unwrap_or("artist-album")))
}

/// A temp path in `dir` that no other fetch in this process shares. The pid
/// alone isn't enough: jobs run concurrently, and two downloads into the same
/// folder (two tracks of one album under Artist › Album) wrote into one file —
/// one renamed it away mid-write, the other landed a mix of both or failed.
/// The counter makes the name per call; the pid keeps two profiles apart.
/// `.tmp` is no media extension, so a rescan meanwhile never indexes one.
fn unique_temp(dir: &Path, kind: &str) -> PathBuf {
    dir.join(format!(".viboplr-{kind}-{}-{}.tmp", std::process::id(), next_seq()))
}

/// One counter for every per-call name in this module (temp files, stage ids).
fn next_seq() -> u64 {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// Remove temp files that a crashed or killed run left in `dir`. With a name
/// per call nothing reuses them, so a force-quit mid-download would otherwise
/// leave a hidden, possibly huge file in the music folder for good. Only files
/// whose process is gone are removed: another profile can be downloading into
/// the same collection right now. Covers the old pid-only names too.
fn sweep_orphaned_temps(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let me = std::process::id();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(pid) = name.to_str().and_then(orphan_temp_pid) else { continue };
        if pid != me && !crate::plugin_programs::process::pid_alive(pid) {
            match std::fs::remove_file(entry.path()) {
                Ok(()) => log::info!("Removed leftover download temp {}", entry.path().display()),
                Err(e) => log::warn!("Couldn't remove leftover download temp {}: {}", entry.path().display(), e),
            }
        }
    }
}

/// The pid in a temp name this module writes (`.viboplr-{dl|stage}-<pid>[-<n>].tmp`).
fn orphan_temp_pid(name: &str) -> Option<u32> {
    let rest = name.strip_prefix(".viboplr-")?.strip_suffix(".tmp")?;
    let rest = rest.strip_prefix("dl-").or_else(|| rest.strip_prefix("stage-"))?;
    let pid = rest.split('-').next()?;
    if pid.is_empty() || !pid.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    pid.parse().ok()
}

/// Move `temp` to `dest` only if nothing is there. A hard link fails on an
/// existing name, so the check and the move are one step: two landings of the
/// same song can't both see `dest` free and the second replace the first (a
/// plain rename replaces silently). The temp is always in the destination's
/// collection, so the link never crosses volumes. A filesystem without hard
/// links (exFAT, some network shares) gets a check-then-rename under a lock,
/// which covers every landing in this process. `AlreadyExists` when taken.
fn place_without_overwrite(temp: &Path, dest: &Path) -> std::io::Result<()> {
    match std::fs::hard_link(temp, dest) {
        Ok(()) => {
            if let Err(e) = std::fs::remove_file(temp) {
                log::warn!("Couldn't remove download temp {} after placing it: {}", temp.display(), e);
            }
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(e),
        Err(_) => {
            static PLACE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let _guard = PLACE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            if dest.exists() {
                return Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists));
            }
            std::fs::rename(temp, dest)
        }
    }
}

/// Undo a fetch whose landing failed. A plugin's resolved file was *moved*
/// into the temp, so deleting the temp would destroy the only copy (a yt-dlp
/// fetch can take minutes): it goes back where the plugin left it. Anything
/// else was downloaded or copied, and the temp is just removed.
fn abandon_temp(temp: &Path, source: &DownloadSource) {
    if let DownloadSource::LocalFile(orig) = source {
        if std::fs::rename(temp, orig).is_ok() {
            return;
        }
        if std::fs::copy(temp, orig).is_ok() {
            let _ = std::fs::remove_file(temp);
            return;
        }
        log::warn!(
            "Couldn't return the resolved file to {}; it is kept at {}",
            orig.display(),
            temp.display()
        );
        return;
    }
    let _ = std::fs::remove_file(temp);
}

pub fn land_download(
    db: &Arc<Database>,
    collection_id: i64,
    subdir: &str,
    layout: crate::downloader::DownloadLayout,
    name: &LandName,
    ext_hint: &str,
    source: DownloadSource,
    tags: Option<LandTags>,
) -> Result<Value, String> {
    land_download_cancellable(db, collection_id, subdir, layout, name, ext_hint, source, tags, None)
}

/// `land_download`, stoppable mid-fetch: the source-download job passes its
/// cancel flag (`DELETE /v1/jobs/{id}`), which the downloader polls.
#[allow(clippy::too_many_arguments)]
pub fn land_download_cancellable(
    db: &Arc<Database>,
    collection_id: i64,
    subdir: &str,
    layout: crate::downloader::DownloadLayout,
    name: &LandName,
    ext_hint: &str,
    source: DownloadSource,
    tags: Option<LandTags>,
    cancel: Option<&std::sync::atomic::AtomicBool>,
) -> Result<Value, String> {
    let LandName { artist, title, .. } = *name;
    if title.trim().is_empty() {
        return Err("title must not be empty".to_string());
    }
    let (root_str, dest_dir) = collection_dest_dir(db, collection_id, subdir)?;

    let named_ext = match ext_hint {
        "auto" | "" => String::new(),
        e => e.trim_start_matches('.').to_ascii_lowercase(),
    };

    std::fs::create_dir_all(&dest_dir).map_err(|e| format!("failed to create {}: {}", dest_dir.display(), e))?;
    sweep_orphaned_temps(&dest_dir);
    let temp = unique_temp(&dest_dir, "dl");
    fetch_into(&source, &temp, cancel)?;
    let final_ext = settle_ext(named_ext, &source, &temp);
    let is_video = crate::scanner::VIDEO_EXTENSIONS.contains(&final_ext.as_str());
    let rel = crate::downloader::download_relative_path(
        layout, artist, title, name.album, name.track_number, is_video, &final_ext,
    );
    let dest = dest_dir.join(&rel);
    let already_exists = || format!("{} already exists — downloads never overwrite", dest.display());
    // Early answer only; `place_without_overwrite` is what actually holds the line.
    if dest.exists() {
        abandon_temp(&temp, &source);
        return Err(already_exists());
    }
    if let Some(parent) = dest.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            abandon_temp(&temp, &source);
            return Err(format!("failed to create {}: {}", parent.display(), e));
        }
    }
    if let Err(e) = place_without_overwrite(&temp, &dest) {
        abandon_temp(&temp, &source);
        return Err(if e.kind() == std::io::ErrorKind::AlreadyExists {
            already_exists()
        } else {
            format!("failed to move downloaded file into place: {}", e)
        });
    }

    // File tags, best-effort (after the rename so lofty sees the real
    // extension; a tag-write failure must not fail a completed download —
    // same contract as the modal's download_to_path). The provider's
    // metadata wins; the names the file was placed under fill the gaps, so a
    // download nobody tagged still indexes as what its folders say — a bare
    // `Artist/Album/02 Title` parses as a title alone.
    let t = tags.unwrap_or_default();
    let _ = crate::downloader::write_tags(
        &dest,
        t.title.as_deref().unwrap_or(title),
        t.artist.as_deref().unwrap_or(artist),
        t.album.as_deref().or(name.album),
        t.track_number.or(name.track_number),
        t.year,
        t.genre.as_deref(),
        t.cover_url.as_deref(),
    );

    let file_size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    let ingested = crate::scanner::ingest_media_file(db, &dest, Some(collection_id), Some(root_str.as_str()));
    if let Some((id, _)) = ingested {
        let _ = db.refresh_track_after_ingest(id);
    }
    Ok(serde_json::json!({
        "path": dest.to_string_lossy(),
        "fileSize": file_size,
        "libraryTrackId": ingested.map(|(id, _)| id),
        "indexed": ingested.is_some(),
        // A row this call created, not one it updated — the caller sends
        // `track-added` for it (`commands::emit_track_added`).
        "newTrack": ingested.is_some_and(|(_, is_new)| is_new),
    }))
}

// --- Replace a track's file ---
//
// Two phases, never one: `stage_replacement` puts the new bytes beside the
// track's file and reports old-vs-new quality; nothing changes until
// `confirm_replacement` names that stage. The pause is the consent step — the
// assistant shows the user the comparison (the in-app upgrade modal's compare
// screen, headless). Staged files end in `.viboplr-replace`, which is no media
// extension, so a rescan meanwhile can never index one.

pub const STAGE_SUFFIX: &str = ".viboplr-replace";

/// The replaceable track: its local file, and the local collection it lives in
/// (a replace updates the row in place, so the root is needed for the path).
struct ReplaceTarget {
    track: crate::models::Track,
    old: PathBuf,
    root: String,
    collection_id: i64,
}

fn replace_target(db: &Database, track_id: i64) -> Result<ReplaceTarget, String> {
    let track = db.get_track_by_id(track_id).map_err(|e| format!("track {}: {}", track_id, e))?;
    let old = local_file_of(&track)?;
    let Some(collection_id) = track.collection_id else {
        return Err(format!("track {} belongs to no collection", track_id));
    };
    let collection = db.get_collection_by_id(collection_id).map_err(|e| e.to_string())?;
    if collection.kind != "local" {
        return Err(format!("track {} is in a {} collection — only local files can be replaced", track_id, collection.kind));
    }
    let Some(root) = collection.path.clone() else {
        return Err(format!("collection \"{}\" has no root path", collection.name));
    };
    if old.strip_prefix(&root).is_err() {
        return Err(format!("track {} sits outside its collection root {}", track_id, root));
    }
    Ok(ReplaceTarget { track, old, root, collection_id })
}

/// `<token>.<ext>`: a hex token (so a re-stage gets a different id and a stale
/// confirm can't swap in the wrong bytes) plus the new file's extension.
fn parse_stage_id(stage_id: &str) -> Result<String, String> {
    let bad = || format!("invalid stageId \"{}\" — use the stageId the stage call returned", stage_id);
    let (token, ext) = stage_id.split_once('.').ok_or_else(bad)?;
    let token_ok = (6..=24).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_hexdigit());
    let ext_ok = (1..=5).contains(&ext.len()) && ext.bytes().all(|b| b.is_ascii_alphanumeric());
    if !token_ok || !ext_ok {
        return Err(bad());
    }
    Ok(ext.to_ascii_lowercase())
}

/// Where a stage lives: beside the track's file, named after its stem. Only
/// ever computed from the track + a validated id — the caller never names a
/// path, so confirm/discard can't reach any other file.
fn staged_path(old: &Path, stage_id: &str) -> Result<PathBuf, String> {
    parse_stage_id(stage_id)?;
    let stem = old.file_stem().and_then(|s| s.to_str()).ok_or("track file has no name")?;
    let parent = old.parent().ok_or("track file has no parent directory")?;
    Ok(parent.join(format!("{}.{}{}", stem, stage_id, STAGE_SUFFIX)))
}

/// A file's audio quality, for the old-vs-new comparison. The format is passed
/// in because a staged file's own name ends in `.viboplr-replace`; lofty
/// sniffs the container from the bytes.
pub fn audio_quality(path: &Path, format: &str) -> Value {
    use lofty::prelude::*;
    let file_size = std::fs::metadata(path).map(|m| m.len()).ok();
    let props = lofty::probe::Probe::open(path)
        .ok()
        .map(|p| p.options(crate::tag_writer::relaxed_parse_options()))
        .and_then(|p| p.guess_file_type().ok())
        .and_then(|p| p.read().ok())
        .map(|f| f.properties().clone());
    serde_json::json!({
        "format": format,
        "fileSize": file_size,
        "durationSecs": props.as_ref().map(|p| p.duration().as_secs_f64()).filter(|d| *d > 0.0),
        "bitrateKbps": props.as_ref().and_then(|p| p.audio_bitrate()),
        "sampleRate": props.as_ref().and_then(|p| p.sample_rate()),
        "bitDepth": props.as_ref().and_then(|p| p.bit_depth()),
        "channels": props.as_ref().and_then(|p| p.channels()),
    })
}

/// Clock + counter: the clock keeps ids apart across runs, the counter within
/// one — the clock alone has microsecond resolution on macOS, so two stages in
/// the same tick got one id and the second replaced the first's bytes.
fn stage_token() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{:012x}{:04x}", (nanos as u64) & 0xffff_ffff_ffff, next_seq() & 0xffff)
}

fn ext_of(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
}

/// Phase one: fetch/move the new bytes next to the track's file and report
/// both files' quality. Touches nothing else — the library row, the old file
/// and the tags all wait for `confirm_replacement`.
pub fn stage_replacement(db: &Database, track_id: i64, ext_hint: &str, source: DownloadSource) -> Result<Value, String> {
    let target = replace_target(db, track_id)?;
    let named_ext = match ext_hint {
        "auto" | "" => String::new(),
        e => e.trim_start_matches('.').to_ascii_lowercase(),
    };
    let parent = target.old.parent().ok_or("track file has no parent directory")?;
    sweep_orphaned_temps(parent);
    let temp = unique_temp(parent, "stage");
    fetch_into(&source, &temp, None)?;
    let ext = settle_ext(named_ext, &source, &temp);
    let stage_id = format!("{}.{}", stage_token(), ext);
    let staged = match staged_path(&target.old, &stage_id) {
        Ok(p) => p,
        Err(e) => {
            abandon_temp(&temp, &source);
            return Err(e);
        }
    };
    if let Err(e) = place_without_overwrite(&temp, &staged) {
        abandon_temp(&temp, &source);
        return Err(format!("failed to stage the replacement: {}", e));
    }
    Ok(serde_json::json!({
        "staged": true,
        "stageId": stage_id,
        "trackId": track_id,
        "title": target.track.title,
        "artistName": target.track.artist_name,
        "albumTitle": target.track.album_title,
        "current": audio_quality(&target.old, &ext_of(&target.old)),
        "replacement": audio_quality(&staged, &ext),
        "note": "nothing was replaced yet — show the user current vs replacement, then re-send with stageId + confirm=true to swap it in (the old file goes to the Trash), or discard=true to throw the staged file away",
    }))
}

/// Phase two: swap the staged file in under the SAME library row (id, DB-only
/// tags, likes, playlists and history all survive), send the old file away via
/// `displace` (production: `trash_replaced`), and re-read the file.
/// `keep_library_tags` first writes the row's own title/artist/album/album
/// artist/track/year into the new file, so the swap can't re-file the track
/// under whatever spelling the new copy carried.
pub fn confirm_replacement(
    db: &Arc<Database>,
    track_id: i64,
    stage_id: &str,
    keep_library_tags: bool,
    displace: &dyn Fn(&Path) -> Result<(), String>,
) -> Result<Value, String> {
    let target = replace_target(db, track_id)?;
    let staged = staged_path(&target.old, stage_id)?;
    if !staged.is_file() {
        return Err("no staged replacement with that stageId for this track (discarded, already confirmed, or never staged) — stage again".to_string());
    }
    let ext = parse_stage_id(stage_id)?;
    let final_path = target.old.with_extension(&ext);
    let same_path = final_path == target.old;
    if !same_path && final_path.exists() {
        return Err(format!(
            "{} already exists — a replace never overwrites a different file; discard this stage or move that file first",
            final_path.display()
        ));
    }
    let previous = audio_quality(&target.old, &ext_of(&target.old));

    // Old file out of the way, new one in. Same name: the old must leave
    // first, and a failed rename then says where it went. Different name: the
    // new one lands first, so a failed trash leaves both copies, never neither.
    let mut old_note: Option<String> = None;
    if same_path {
        displace(&target.old)?;
        std::fs::rename(&staged, &final_path).map_err(|e| {
            format!("the old file was moved to the Trash but the replacement couldn't be moved into place ({}) — restore it from the Trash", e)
        })?;
    } else {
        std::fs::rename(&staged, &final_path).map_err(|e| format!("failed to move the replacement into place: {}", e))?;
        if let Err(e) = displace(&target.old) {
            log::warn!("Replace kept the old file {}: {}", target.old.display(), e);
            old_note = Some(format!("the old file is still on disk: {}", e));
        }
    }

    if keep_library_tags {
        if let Err(e) = write_library_identity(&final_path, &target.track) {
            log::warn!("Replace: couldn't write library tags into {}: {}", final_path.display(), e);
        }
    }

    if final_path.strip_prefix(Path::new(&target.root)).is_err() {
        return Err("replacement landed outside the collection root".to_string());
    }
    // The scanner's own form (platform separators): the re-read below upserts
    // by (collection, path), so a `/` path here made it insert a second row.
    let rel = crate::scanner::stored_relative_path(&final_path, &target.root);
    if !same_path {
        db.update_track_path(track_id, &rel)
            .map_err(|e| format!("file replaced but the library row wasn't updated: {}", e))?;
    }
    let row = crate::scanner::reprocess_media_file(db, &final_path, Some(target.collection_id), Some(target.root.as_str()));
    if let Some(id) = row {
        if let Err(e) = db.refresh_track_after_ingest(id) {
            log::error!("Failed to refresh track {} after replace: {}", id, e);
        }
    }
    // The re-read may have moved the track to another artist/album (when the
    // file's own tags were kept); drop the old ones if it was their last track.
    if let Err(e) = db.recount_and_prune_entities(target.track.artist_id, target.track.album_id) {
        log::error!("Failed to recount entities after replace: {}", e);
    }

    Ok(serde_json::json!({
        "replaced": true,
        "trackId": row.unwrap_or(track_id),
        "path": final_path.to_string_lossy(),
        "previousPath": target.old.to_string_lossy(),
        "previous": previous,
        "current": audio_quality(&final_path, &ext),
        "oldFile": old_note.unwrap_or_else(|| "moved to the Trash".to_string()),
        "note": if same_path {
            "same file name — queue entries keep working"
        } else {
            "the file extension changed: live queue entries and .m3u playlist files still hold the old path; library playlists (by id) follow automatically"
        },
    }))
}

/// Throw a stage away. Idempotent: an already-gone stage is not an error.
pub fn discard_replacement(db: &Database, track_id: i64, stage_id: &str) -> Result<Value, String> {
    let target = replace_target(db, track_id)?;
    let staged = staged_path(&target.old, stage_id)?;
    let existed = staged.is_file();
    if existed {
        std::fs::remove_file(&staged).map_err(|e| format!("failed to remove the staged file: {}", e))?;
    }
    Ok(serde_json::json!({ "discarded": existed, "trackId": track_id, "stageId": stage_id }))
}

/// Write a library row's identity into a file's primary tag, leaving every
/// other field (art, lyrics, ReplayGain the file brought) as the file has it.
fn write_library_identity(path: &Path, track: &crate::models::Track) -> Result<(), String> {
    use lofty::config::WriteOptions;
    use lofty::prelude::*;
    use lofty::tag::items::Timestamp;
    use lofty::tag::{ItemKey, Tag};
    let mut file = crate::tag_writer::read_tagged_file(path).map_err(|e| e.to_string())?;
    let tag_type = file.primary_tag_type();
    if file.tag(tag_type).is_none() {
        file.insert_tag(Tag::new(tag_type));
    }
    let tag = file.tag_mut(tag_type).ok_or("no writable tag")?;
    tag.set_title(track.title.clone());
    if let Some(a) = &track.artist_name {
        tag.set_artist(a.clone());
    }
    if let Some(a) = &track.album_title {
        tag.set_album(a.clone());
    }
    if let Some(aa) = track.album_artist_name.as_ref().filter(|aa| Some(*aa) != track.artist_name.as_ref()) {
        tag.insert_text(ItemKey::AlbumArtist, aa.clone());
    }
    if let Some(n) = track.track_number.filter(|n| *n > 0) {
        tag.set_track(n as u32);
    }
    if let Some(y) = track.year {
        tag.set_date(Timestamp { year: y as u16, month: None, day: None, hour: None, minute: None, second: None });
    }
    tag.save_to_path(path, WriteOptions::default()).map_err(|e| e.to_string())
}

/// Production displacement for a confirmed replace: Trash locally, plain
/// remove on network shares (no recycle bin there).
pub fn trash_replaced(path: &Path) -> Result<(), String> {
    displace_existing(path)
}

/// `trash_replaced` for the in-app replace, which swaps the file of the track
/// that may be playing: the player has just been told to let go of it, but
/// the engine closes its handle on its own thread a moment later (on Windows
/// an open handle makes the move fail). A short bounded retry covers that
/// gap; a file some other program holds still fails, after ~2.5s.
pub fn trash_replaced_patiently(path: &Path) -> Result<(), String> {
    retry_displace(path, &trash_replaced, 10, std::time::Duration::from_millis(250))
}

fn retry_displace(
    path: &Path,
    displace: &dyn Fn(&Path) -> Result<(), String>,
    attempts: u32,
    wait: std::time::Duration,
) -> Result<(), String> {
    let mut last = String::new();
    for attempt in 0..attempts.max(1) {
        if attempt > 0 {
            std::thread::sleep(wait);
        }
        match displace(path) {
            Ok(()) => return Ok(()),
            Err(e) => last = e,
        }
    }
    Err(last)
}

/// Download a track's *own* source — `subsonic://` / `jellyfin://` or a direct `http(s)://`
/// URL — into a local collection, then index the file so it becomes a library
/// row. Source-faithful by rule: this never resolves through a download
/// provider, never picks a different copy, and refuses every other scheme
/// (see conventions.md "Mixtape export is source-faithful" — same contract).
/// Plugin-scheme tracks download through `POST /v1/downloads/plugin`, where
/// the OWNING plugin resolves them (never a provider picked on the user's
/// behalf).
pub fn download_track_source(
    db: &Arc<Database>,
    track_id: i64,
    collection_id: i64,
    subdir: &str,
    layout: crate::downloader::DownloadLayout,
    cancel: Option<&std::sync::atomic::AtomicBool>,
) -> Result<Value, String> {
    let track = db.get_track_by_id(track_id).map_err(|e| format!("track {}: {}", track_id, e))?;
    let (url, ext) = if crate::commands::is_server_location(&track.path) {
        let target = crate::commands::resolve_server_download_target(db, &track.path, None)?;
        (target.url, target.ext)
    } else if track.path.starts_with("http://") || track.path.starts_with("https://") {
        (track.path.clone(), crate::commands::ext_from_direct_url(&track.path))
    } else if track.path.starts_with("file://") {
        return Err("this track is already a local file — nothing to download".to_string());
    } else {
        return Err(format!(
            "only a track's own subsonic://, jellyfin:// or http(s):// source can be downloaded here (source-faithful); \
             a {} track is downloaded via POST /v1/downloads/plugin through its owning plugin",
            track.path.split("://").next().unwrap_or("plugin")
        ));
    };

    let artist = track.artist_name.as_deref().unwrap_or("Unknown Artist");
    let ext_hint = if ext == "auto" {
        track.format.clone().unwrap_or_default().to_ascii_lowercase()
    } else {
        ext
    };
    let name = LandName {
        artist,
        title: &track.title,
        album: track.album_title.as_deref(),
        track_number: track.track_number.and_then(|n| u32::try_from(n).ok()),
    };
    land_download_cancellable(db, collection_id, subdir, layout, &name, &ext_hint, DownloadSource::Url(url, None), None, cancel)
}

pub const MAX_MIXTAPE_TRACKS: usize = 200;
/// Where a mixtape lands when the caller names no subdir.
pub const DEFAULT_MIXTAPE_SUBDIR: &str = "Mixtapes";

/// Pack library tracks into a `.mixtape` file — the archive the app's own
/// Export Mixtape writes, audio included — at
/// `<collection root>/<subdir>/<title>.mixtape`, ready for the user to share.
///
/// The export is the app's (`commands::run_full_export`), so it carries the
/// same source-faithful rule: local files are packed, a Subsonic or direct
/// http(s) source is downloaded as itself, and a plugin-scheme track is
/// skipped and reported — never resolved through a provider. To include such
/// a track, download it first (`POST /v1/downloads/plugin`) and pass the
/// library track that lands. Never overwrites; the name comes from the title.
#[allow(clippy::too_many_arguments)]
pub fn create_mixtape(
    db: &Arc<Database>,
    app_dir: &Path,
    collection_id: i64,
    subdir: &str,
    title: &str,
    track_ids: &[i64],
    description: Option<&str>,
    cancel: Option<&std::sync::atomic::AtomicBool>,
) -> Result<Value, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("title must not be empty".to_string());
    }
    if title.chars().count() > 120 {
        return Err("title is too long (120 characters at most)".to_string());
    }
    if track_ids.is_empty() {
        return Err("trackIds must name at least one track".to_string());
    }
    if track_ids.len() > MAX_MIXTAPE_TRACKS {
        return Err(format!("at most {} tracks per mixtape", MAX_MIXTAPE_TRACKS));
    }

    let (_, dest_dir) = collection_dest_dir(db, collection_id, subdir)?;
    let filename = format!("{}.mixtape", crate::downloader::sanitize_filename(title));
    validate_filename(&filename)?;
    let dest = dest_dir.join(&filename);
    if dest.exists() {
        return Err(format!("{} already exists — pick another title", dest.display()));
    }

    let mut tracks = Vec::with_capacity(track_ids.len());
    for &id in track_ids {
        let t = db.get_track_by_id(id).map_err(|e| format!("track {}: {}", id, e))?;
        tracks.push(crate::models::MixtapeExportTrackInput {
            id: Some(t.id),
            title: t.title,
            artist: t.artist_name,
            album: t.album_title,
            duration_secs: t.duration_secs,
            path: Some(t.path),
            image_url: None,
            is_live: false,
        });
    }
    // The cover is the first album with a cached image, keyed the way the
    // image cache keys albums (by album artist).
    let cover_image_path = track_ids.iter().find_map(|&id| {
        let t = db.get_track_by_id(id).ok()?;
        let album = t.album_title.as_deref()?;
        let artist = t.album_artist_name.as_deref().or(t.artist_name.as_deref())?;
        let slug = crate::entity_image::entity_image_slug("album", album, Some(artist));
        crate::entity_image::get_image_path(app_dir, "album", &slug).map(|p| p.to_string_lossy().to_string())
    });
    let mut metadata = std::collections::HashMap::new();
    if let Some(d) = description.map(str::trim).filter(|d| !d.is_empty()) {
        metadata.insert("description".to_string(), d.chars().take(500).collect());
    }

    std::fs::create_dir_all(&dest_dir).map_err(|e| format!("failed to create {}: {}", dest_dir.display(), e))?;
    let options = crate::models::MixtapeFullExportOptions {
        title: title.to_string(),
        mixtape_type: crate::models::MixtapeType::Custom,
        metadata,
        created_by: None,
        cover_image_path,
        include_thumbs: true,
        tracks,
        format: None,
    };
    // Its own temp dir: the app's export dialog uses `temp_mixtape_export`,
    // and an export removes its temp dir when it finishes.
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let temp_dir = app_dir.join(format!("temp_mixtape_export-{}", nanos));
    // The job's flag (`DELETE /v1/jobs/{id}`) when there is one; the export
    // polls it between tracks.
    let never = std::sync::atomic::AtomicBool::new(false);
    let dest_str = dest.to_string_lossy().to_string();
    let outcome = crate::commands::run_full_export(db, app_dir, &temp_dir, options, &dest_str, cancel.unwrap_or(&never), &|_| {})?;
    Ok(serde_json::json!({
        "path": dest_str,
        "fileSize": outcome.file_size,
        "requested": track_ids.len(),
        "packed": outcome.packed,
        "skipped": outcome.skipped,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::downloader::DownloadLayout;
    use serde_json::json;

    #[test]
    fn test_concurrent_fetches_into_one_folder_get_their_own_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let names: std::collections::HashSet<PathBuf> = std::thread::scope(|s| {
            let handles: Vec<_> = (0..8).map(|_| s.spawn(|| unique_temp(dir.path(), "dl"))).collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        assert_eq!(names.len(), 8, "two fetches shared a temp file");
        for p in &names {
            assert_eq!(p.parent(), Some(dir.path()));
            assert_eq!(p.extension().and_then(|e| e.to_str()), Some("tmp"));
        }
    }

    #[test]
    fn test_scopes_fail_closed_without_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let scopes = load_scopes(dir.path());
        assert_eq!(scopes, WriteScopes::default());
        assert!(!scopes.allows(Scope::ModifyTags));
        assert!(!scopes.allows(Scope::ManageFiles));
        assert!(!scopes.allows(Scope::Downloads));
        assert!(!scopes.allows(Scope::PluginActions));
        assert!(!scopes.allows(Scope::UiInput));
    }

    #[test]
    fn test_scopes_file_without_ui_input_reads_it_as_off() {
        // Every scope that existed before it on: none of them grants it.
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(SCOPES_FILE),
            r#"{"modifyTags":true,"manageFiles":true,"downloads":true,"pluginActions":true,"deleteTracks":true}"#,
        )
        .unwrap();
        let scopes = load_scopes(dir.path());
        assert!(scopes.allows(Scope::DeleteTracks));
        assert!(!scopes.allows(Scope::UiInput));
    }

    #[test]
    fn test_scopes_file_without_plugin_actions_reads_it_as_off() {
        // A permissions file written before the scope existed must not grant it.
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(SCOPES_FILE),
            r#"{"modifyTags":true,"manageFiles":true,"downloads":true}"#,
        )
        .unwrap();
        let scopes = load_scopes(dir.path());
        assert!(scopes.allows(Scope::Downloads));
        assert!(!scopes.allows(Scope::PluginActions));
    }

    #[test]
    fn test_scopes_fail_closed_on_garbage() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(SCOPES_FILE), "not json").unwrap();
        assert_eq!(load_scopes(dir.path()), WriteScopes::default());
    }

    #[test]
    fn test_scopes_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let scopes = WriteScopes { modify_tags: true, manage_files: false, downloads: true, plugin_actions: true, delete_tracks: false, ui_input: true };
        save_scopes(dir.path(), &scopes).unwrap();
        let loaded = load_scopes(dir.path());
        assert_eq!(loaded, scopes);
        assert!(loaded.allows(Scope::ModifyTags));
        assert!(!loaded.allows(Scope::ManageFiles));
        assert!(loaded.allows(Scope::Downloads));
        assert!(loaded.allows(Scope::PluginActions));
        assert!(loaded.allows(Scope::UiInput));
    }

    /// Low = nothing, Full = everything, Custom = any mix — derived, so a
    /// file written by the old six-switch UI lands on the right level.
    #[test]
    fn test_access_level_is_derived_from_the_scopes() {
        assert_eq!(WriteScopes::default().access_level(), AccessLevel::Low);
        assert_eq!(WriteScopes::ALL.access_level(), AccessLevel::Full);
        assert_eq!(WriteScopes { ui_input: true, ..Default::default() }.access_level(), AccessLevel::Custom);
        assert_eq!(WriteScopes { ui_input: false, ..WriteScopes::ALL }.access_level(), AccessLevel::Custom);
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load_scopes(dir.path()).access_level(), AccessLevel::Low, "no file is Low");
    }

    /// A refusal names the missing switch, the level the user is on, and both
    /// ways to fix it — the caller relays it, so it must be actionable alone.
    #[test]
    fn test_scope_refusal_tells_the_caller_what_to_change() {
        let dir = tempfile::tempdir().unwrap();
        let err = require_scope(dir.path(), Scope::DeleteTracks).unwrap_err();
        assert!(err.contains("\"Delete tracks\""), "{}", err);
        assert!(err.contains("(Low)"), "{}", err);
        assert!(err.contains("Settings → AI control"), "{}", err);
        assert!(err.contains("Full") && err.contains("Custom"), "{}", err);
        let details = scope_refusal_details(Scope::DeleteTracks, AccessLevel::Custom);
        assert_eq!(details["permission"], "deleteTracks");
        assert_eq!(details["accessLevel"], "custom");
        save_scopes(dir.path(), &WriteScopes::ALL).unwrap();
        assert!(require_scope(dir.path(), Scope::DeleteTracks).is_ok());
    }

    #[test]
    fn test_parse_relative_dir_accepts_normal_nesting() {
        assert_eq!(parse_relative_dir("Artist/Album").unwrap(), PathBuf::from("Artist/Album"));
        assert_eq!(parse_relative_dir("").unwrap(), PathBuf::new());
        assert_eq!(parse_relative_dir("./Artist").unwrap(), PathBuf::from("Artist"));
    }

    #[test]
    fn test_parse_relative_dir_refuses_traversal_and_absolutes() {
        assert!(parse_relative_dir("../outside").is_err());
        assert!(parse_relative_dir("a/../../b").is_err());
        assert!(parse_relative_dir("/etc").is_err());
        assert!(parse_relative_dir("\\\\server\\share").is_err());
        assert!(parse_relative_dir("C:\\Music").is_err());
        assert!(parse_relative_dir("C:/Music").is_err());
    }

    #[test]
    fn test_ensure_within_root_allows_nonexistent_subdirs() {
        let dir = tempfile::tempdir().unwrap();
        let candidate = dir.path().join("New Artist").join("New Album").join("x.mp3");
        ensure_within_root(dir.path(), &candidate).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn test_ensure_within_root_catches_symlink_escape() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let link = root.path().join("link");
        std::os::unix::fs::symlink(outside.path(), &link).unwrap();
        let candidate = link.join("escaped.mp3");
        assert!(ensure_within_root(root.path(), &candidate).is_err());
    }

    // --- Operation tests (in-memory DB + tempdir collection) ---

    fn seed_local(root: &Path) -> (Database, i64, i64) {
        let db = Database::new_in_memory().expect("in-memory db");
        let col = db
            .add_collection("local", "Test", Some(root.to_str().unwrap()), None, None, None, None, None)
            .unwrap();
        let artist = db.get_or_create_artist("Mover").unwrap();
        std::fs::write(root.join("a.mp3"), b"x").unwrap();
        let id = db
            .upsert_track("a.mp3", "Song A", Some(artist), None, None, Some(100.0), Some("mp3"), None, None, Some(col.id), None)
            .unwrap();
        (db, id, col.id)
    }

    #[test]
    fn test_plan_and_apply_move_updates_disk_and_db() {
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, _col) = seed_local(root.path());

        let moves = vec![MoveRequest {
            track_id,
            to_dir: Some("Mover/Album".to_string()),
            new_name: Some("01 Song A.mp3".to_string()),
        }];
        let (plan, hash) = plan_moves(&db, &moves).unwrap();
        assert_eq!(plan.len(), 1);
        assert_eq!(hash, plan_hash(&plan));
        // `to` is a native path (backslashes on Windows) — compare by component.
        assert!(
            Path::new(&plan[0].to).ends_with(Path::new("Mover").join("Album").join("01 Song A.mp3")),
            "to was {}",
            plan[0].to
        );
        // Planning touches nothing.
        assert!(root.path().join("a.mp3").exists());

        let result = apply_moves(&db, &plan);
        assert_eq!(result["failed"].as_array().unwrap().len(), 0);
        assert_eq!(result["moved"].as_array().unwrap().len(), 1);
        assert!(!root.path().join("a.mp3").exists());
        assert!(root.path().join("Mover/Album/01 Song A.mp3").exists());
        // The row kept its id and now computes the new URI.
        let track = db.get_track_by_id(track_id).unwrap();
        assert!(track.path.ends_with(&crate::scanner::native_relative_path("Mover/Album/01 Song A.mp3")), "path was {}", track.path);
        assert!(track.path.starts_with("file://"));
        // The row is stored the way a scan stores it: re-reading the moved file
        // updates THIS row instead of adding the file a second time.
        let col = track.collection_id.unwrap();
        let db = Arc::new(db);
        let on_disk = root.path().join("Mover").join("Album").join("01 Song A.mp3");
        let reread = crate::scanner::reprocess_media_file(&db, &on_disk, Some(col), root.path().to_str());
        assert_eq!(reread, Some(track_id));
        assert_eq!(db.get_track_count_for_collection(col).unwrap(), 1);
    }

    #[test]
    fn test_plan_refuses_traversal_extension_change_and_overwrite() {
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, _col) = seed_local(root.path());

        let escape = vec![MoveRequest { track_id, to_dir: Some("../out".into()), new_name: None }];
        assert!(plan_moves(&db, &escape).is_err());

        let ext_change = vec![MoveRequest { track_id, to_dir: None, new_name: Some("a.flac".into()) }];
        assert!(plan_moves(&db, &ext_change).unwrap_err().contains("extension"));

        std::fs::write(root.path().join("taken.mp3"), b"y").unwrap();
        let collide = vec![MoveRequest { track_id, to_dir: None, new_name: Some("taken.mp3".into()) }];
        assert!(plan_moves(&db, &collide).unwrap_err().contains("never overwrite"));

        let noop = vec![MoveRequest { track_id, to_dir: None, new_name: None }];
        assert!(plan_moves(&db, &noop).unwrap_err().contains("no-op"));
    }

    #[test]
    fn test_plan_refuses_non_local_collections() {
        let db = Database::new_in_memory().unwrap();
        let col = db
            .add_collection("subsonic", "Navi", None, Some("https://x"), Some("u"), Some("p"), None, None)
            .unwrap();
        let id = db
            .upsert_track("remote-1", "Remote", None, None, None, None, Some("mp3"), None, None, Some(col.id), None)
            .unwrap();
        let moves = vec![MoveRequest { track_id: id, to_dir: Some("x".into()), new_name: None }];
        assert!(plan_moves(&db, &moves).is_err());
    }

    #[test]
    fn test_write_lyrics_file_creates_and_respects_overwrite() {
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, _col) = seed_local(root.path());

        let synced = "[00:01.00] hello\n[00:02.00] world";
        let out = write_lyrics_file(&db, track_id, synced, "auto", false).unwrap();
        assert_eq!(out["kind"], json!("synced"));
        let lrc = root.path().join("a.lrc");
        assert!(lrc.exists());
        // Recorded as the track's lyrics, so a library lookup — which reads
        // what the scan stored — shows it without a Full Rescan.
        let stored = db.get_track_lyrics(track_id).unwrap().expect("recorded");
        assert_eq!(stored.text.as_deref(), Some(synced));
        assert_eq!(out["shownFrom"], json!("sidecar"));

        // Existing file without overwrite is refused…
        let err = write_lyrics_file(&db, track_id, synced, "synced", false).unwrap_err();
        assert!(err.contains("already exists"));
        // …and plain lyrics land in .txt next to the same stem.
        let out = write_lyrics_file(&db, track_id, "just words", "plain", false).unwrap();
        assert_eq!(out["kind"], json!("plain"));
        assert!(root.path().join("a.txt").exists());
    }

    #[test]
    fn test_write_lyrics_rejects_empty_oversized_and_remote() {
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, col) = seed_local(root.path());
        assert!(write_lyrics_file(&db, track_id, "   ", "auto", false).is_err());
        assert!(write_lyrics_file(&db, track_id, &"x".repeat(200_001), "auto", false).is_err());
        assert!(write_lyrics_file(&db, track_id, "x", "verse", false).is_err());

        let remote = db
            .upsert_track("r-1", "Remote", None, None, None, None, Some("mp3"), None, None, Some(col), None)
            .unwrap();
        // Same collection but the file doesn't exist on disk.
        assert!(write_lyrics_file(&db, remote, "x", "auto", false).is_err());
    }

    #[test]
    fn test_download_refuses_plugin_schemes_and_local_files() {
        let root = tempfile::tempdir().unwrap();
        let (db, local_id, col) = seed_local(root.path());
        let db = Arc::new(db);

        let err = download_track_source(&db, local_id, col, "", DownloadLayout::Flat, None).unwrap_err();
        assert!(err.contains("already a local file"));

        let plugin = db
            .upsert_track("ytdlp://abc", "Plugin Track", None, None, None, None, None, None, None, None, None)
            .unwrap();
        let err = download_track_source(&db, plugin, col, "", DownloadLayout::Flat, None).unwrap_err();
        assert!(err.contains("source-faithful"), "got: {}", err);
    }

    #[test]
    fn test_download_validates_destination_before_any_network() {
        let root = tempfile::tempdir().unwrap();
        let db = Arc::new(Database::new_in_memory().unwrap());
        let col = db
            .add_collection("local", "Dest", Some(root.path().to_str().unwrap()), None, None, None, None, None)
            .unwrap();
        let artist = db.get_or_create_artist("Web Artist").unwrap();
        let remote = db
            .upsert_track(
                "https://example.com/media/song.flac", "Web Song", Some(artist),
                None, None, None, Some("flac"), None, None, None, None,
            )
            .unwrap();
        // Traversal in the subdir is refused before the URL is ever fetched.
        let err = download_track_source(&db, remote, col.id, "../evil", DownloadLayout::Flat, None).unwrap_err();
        assert!(err.contains(".."), "got: {}", err);
        // A disabled or non-local destination collection is refused too.
        let sub = db
            .add_collection("subsonic", "Navi", None, Some("https://x"), Some("u"), Some("p"), None, None)
            .unwrap();
        let err = download_track_source(&db, remote, sub.id, "", DownloadLayout::Flat, None).unwrap_err();
        assert!(err.contains("not a local folder"), "got: {}", err);
    }

    #[test]
    fn test_create_mixtape_packs_local_tracks_and_reports_the_rest() {
        let root = tempfile::tempdir().unwrap();
        let app_dir = tempfile::tempdir().unwrap();
        let (db, local_id, col) = seed_local(root.path());
        let db = Arc::new(db);
        let plugin = db
            .upsert_track("ytdlp://abc", "Plugin Track", None, None, None, None, None, None, None, None, None)
            .unwrap();

        let value = create_mixtape(
            &db, app_dir.path(), col, DEFAULT_MIXTAPE_SUBDIR, "Road Trip", &[local_id, plugin], Some("for the drive"), None,
        )
        .unwrap();
        assert_eq!(value["requested"], 2);
        assert_eq!(value["packed"], 1);
        // Source-faithful: the plugin track is reported, never resolved.
        let skipped = value["skipped"].as_array().unwrap();
        assert_eq!(skipped.len(), 1);
        assert!(skipped[0].as_str().unwrap().contains("not available offline"), "got: {:?}", skipped);

        let dest = root.path().join("Mixtapes").join("Road Trip.mixtape");
        assert_eq!(value["path"].as_str().unwrap(), dest.to_string_lossy());
        let preview = crate::mixtape::read_mixtape(&dest, app_dir.path()).unwrap();
        assert_eq!(preview.manifest.title, "Road Trip");
        assert_eq!(preview.manifest.tracks.len(), 1);
        assert_eq!(preview.manifest.tracks[0].title, "Song A");
        assert_eq!(preview.manifest.metadata.get("description").map(String::as_str), Some("for the drive"));

        // Never overwrites, and leaves no temp dir behind.
        let err = create_mixtape(&db, app_dir.path(), col, DEFAULT_MIXTAPE_SUBDIR, "Road Trip", &[local_id], None, None)
            .unwrap_err();
        assert!(err.contains("already exists"), "got: {}", err);
        let leftovers = std::fs::read_dir(app_dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with("temp_mixtape_export"))
            .count();
        assert_eq!(leftovers, 0);
    }

    #[test]
    fn test_create_mixtape_refuses_bad_requests_before_writing() {
        let root = tempfile::tempdir().unwrap();
        let app_dir = tempfile::tempdir().unwrap();
        let (db, local_id, col) = seed_local(root.path());
        let db = Arc::new(db);
        let make = |title: &str, ids: &[i64], subdir: &str| create_mixtape(&db, app_dir.path(), col, subdir, title, ids, None, None);

        assert!(make("  ", &[local_id], "").unwrap_err().contains("title"));
        assert!(make("Empty", &[], "").unwrap_err().contains("at least one"));
        let many = vec![local_id; MAX_MIXTAPE_TRACKS + 1];
        assert!(make("Huge", &many, "").unwrap_err().contains("at most"));
        assert!(make("Escape", &[local_id], "../out").unwrap_err().contains(".."));

        // Nothing packable → an error and no file.
        let plugin = db
            .upsert_track("ytdlp://abc", "Plugin Track", None, None, None, None, None, None, None, None, None)
            .unwrap();
        let err = make("Nothing", &[plugin], "").unwrap_err();
        assert!(err.contains("No tracks could be resolved"), "got: {}", err);
        assert!(!root.path().join("Nothing.mixtape").exists());
    }

    #[test]
    fn test_land_download_moves_a_resolved_local_file_and_indexes_it() {
        // The plugin-resolve path: the provider already fetched the file
        // (yt-dlp's temp output); landing moves it in, names it, indexes it.
        let staging = tempfile::tempdir().unwrap();
        let resolved = staging.path().join("dl-output.mp3");
        std::fs::write(&resolved, b"ID3fakebytes").unwrap();

        let root = tempfile::tempdir().unwrap();
        let db = Arc::new(Database::new_in_memory().unwrap());
        let col = db
            .add_collection("local", "Dest", Some(root.path().to_str().unwrap()), None, None, None, None, None)
            .unwrap();

        let name = LandName { artist: "Web Artist", title: "Web Song", album: Some("Web Album"), track_number: Some(3) };
        let out = land_download(
            &db, col.id, "Web Artist/Singles", DownloadLayout::Flat, &name, "",
            DownloadSource::LocalFile(resolved.clone()), None,
        )
        .unwrap();
        let dest = root.path().join("Web Artist/Singles/Web Artist - Web Song.mp3");
        assert!(dest.exists());
        assert!(!resolved.exists(), "the temp file is moved, not copied and left behind");
        assert_eq!(out["indexed"], json!(true));
        let id = out["libraryTrackId"].as_i64().unwrap();
        let track = db.get_track_by_id(id).unwrap();
        assert!(track.path.ends_with("Web Artist - Web Song.mp3"));

        // Landing the same name again is a conflict, never an overwrite.
        std::fs::write(&resolved, b"ID3other").unwrap();
        let err = land_download(
            &db, col.id, "Web Artist/Singles", DownloadLayout::Flat, &name, "mp3",
            DownloadSource::LocalFile(resolved.clone()), None,
        )
        .unwrap_err();
        assert!(err.contains("never overwrite"));
        // The refused landing gives the plugin's file back rather than deleting
        // the only copy, and leaves no temp behind in the collection.
        assert_eq!(std::fs::read(&resolved).unwrap(), b"ID3other");
        assert_eq!(std::fs::read(&dest).unwrap(), b"ID3fakebytes");
        let leftovers: Vec<_> = std::fs::read_dir(root.path().join("Web Artist/Singles"))
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temp left behind: {leftovers:?}");
    }

    fn dest_collection() -> (tempfile::TempDir, Arc<Database>, i64) {
        let root = tempfile::tempdir().unwrap();
        let db = Arc::new(Database::new_in_memory().unwrap());
        let col = db
            .add_collection("local", "Dest", Some(root.path().to_str().unwrap()), None, None, None, None, None)
            .unwrap();
        (root, db, col.id)
    }

    #[test]
    fn test_concurrent_downloads_into_one_album_folder_all_land_intact() {
        // Two tracks of one album land in the same Artist/Album folder at once.
        // With a shared temp name one renamed the other's half-written file away.
        let (root, db, col) = dest_collection();
        let sources = tempfile::tempdir().unwrap();
        let n = 6;
        let srcs: Vec<PathBuf> = (0..n)
            .map(|i| {
                let p = sources.path().join(format!("src{i}.mp3"));
                std::fs::write(&p, format!("ID3track{i}").repeat(4096)).unwrap();
                p
            })
            .collect();
        let titles: Vec<String> = (0..n).map(|i| format!("Song {i}")).collect();
        std::thread::scope(|s| {
            for i in 0..n {
                let (db, src, title) = (&db, &srcs[i], &titles[i]);
                s.spawn(move || {
                    let name = LandName { artist: "A", title, album: Some("Al"), track_number: Some(i as u32 + 1) };
                    land_download(db, col, "", DownloadLayout::ArtistAlbum, &name, "mp3", DownloadSource::CopyOf(src.clone()), None)
                        .unwrap();
                });
            }
        });
        for i in 0..n {
            let dest = root.path().join(format!("A/Al/{:02} Song {i}.mp3", i + 1));
            assert_eq!(std::fs::read(&dest).unwrap(), std::fs::read(&srcs[i]).unwrap(), "{} is not its own bytes", dest.display());
        }
    }

    #[test]
    fn test_concurrent_downloads_of_one_song_land_once_and_never_overwrite() {
        // Both fetches finish and both see the destination free; exactly one may
        // land, the rest are refused, and the file is the winner's own bytes.
        let (root, db, col) = dest_collection();
        let sources = tempfile::tempdir().unwrap();
        let n = 8;
        let srcs: Vec<PathBuf> = (0..n)
            .map(|i| {
                let p = sources.path().join(format!("src{i}.mp3"));
                std::fs::write(&p, format!("ID3copy{i}")).unwrap();
                p
            })
            .collect();
        let results: Vec<(usize, Result<Value, String>)> = std::thread::scope(|s| {
            let handles: Vec<_> = (0..n)
                .map(|i| {
                    let (db, src) = (&db, &srcs[i]);
                    s.spawn(move || {
                        let name = LandName { artist: "A", title: "Same", album: None, track_number: None };
                        (i, land_download(db, col, "x", DownloadLayout::Flat, &name, "mp3", DownloadSource::CopyOf(src.clone()), None))
                    })
                })
                .collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        let winners: Vec<usize> = results.iter().filter(|(_, r)| r.is_ok()).map(|(i, _)| *i).collect();
        assert_eq!(winners.len(), 1, "results: {results:?}");
        for (_, r) in &results {
            if let Err(e) = r {
                assert!(e.contains("never overwrite"), "unexpected error: {e}");
            }
        }
        let dest = root.path().join("x/A - Same.mp3");
        assert_eq!(std::fs::read(&dest).unwrap(), format!("ID3copy{}", winners[0]).into_bytes());
        let leftovers = std::fs::read_dir(root.path().join("x")).unwrap().count();
        assert_eq!(leftovers, 1, "only the landed file should remain");
    }

    #[test]
    fn test_place_without_overwrite_refuses_a_taken_name() {
        let dir = tempfile::tempdir().unwrap();
        let (temp, dest) = (dir.path().join("t.tmp"), dir.path().join("d.mp3"));
        std::fs::write(&temp, b"new").unwrap();
        std::fs::write(&dest, b"old").unwrap();
        let e = place_without_overwrite(&temp, &dest).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&dest).unwrap(), b"old");
        assert!(temp.exists(), "a refused placement leaves the temp to the caller");
        std::fs::remove_file(&dest).unwrap();
        place_without_overwrite(&temp, &dest).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"new");
        assert!(!temp.exists());
    }

    #[test]
    fn test_orphan_temp_pid_reads_only_our_temp_names() {
        assert_eq!(orphan_temp_pid(".viboplr-dl-123-4.tmp"), Some(123));
        assert_eq!(orphan_temp_pid(".viboplr-stage-77-0.tmp"), Some(77));
        assert_eq!(orphan_temp_pid(".viboplr-dl-123.tmp"), Some(123), "the old pid-only name");
        for other in [".viboplr-import-1.tmp", ".viboplr-dl-.tmp", ".viboplr-dl-x1-2.tmp", "song.tmp", ".viboplr-dl-1-2.mp3"] {
            assert_eq!(orphan_temp_pid(other), None, "{other}");
        }
    }

    #[test]
    fn test_sweep_removes_dead_processes_temps_and_keeps_live_ones() {
        let dir = tempfile::tempdir().unwrap();
        // A pid this high is never alive.
        let dead = dir.path().join(".viboplr-dl-4000000000-3.tmp");
        let dead_old = dir.path().join(".viboplr-stage-4000000001.tmp");
        let mine = dir.path().join(format!(".viboplr-dl-{}-9.tmp", std::process::id()));
        let music = dir.path().join("01 Song.mp3");
        for p in [&dead, &dead_old, &mine, &music] {
            std::fs::write(p, b"x").unwrap();
        }
        sweep_orphaned_temps(dir.path());
        assert!(!dead.exists() && !dead_old.exists());
        assert!(mine.exists(), "a download in flight in this process is never swept");
        assert!(music.exists());
    }

    #[test]
    fn test_stage_tokens_differ_within_one_clock_tick() {
        let tokens: std::collections::HashSet<String> = (0..1000).map(|_| stage_token()).collect();
        assert_eq!(tokens.len(), 1000);
        let id = format!("{}.flac", tokens.iter().next().unwrap());
        assert!(parse_stage_id(&id).is_ok(), "{id} must pass the stageId check");
    }

    #[test]
    fn test_land_download_follows_the_folder_layout() {
        // No subdir: the user's Artist › Album layout, like the download
        // modal's — audio under Artist/Album/NN Title, video under Videos/.
        let root = tempfile::tempdir().unwrap();
        let db = Arc::new(Database::new_in_memory().unwrap());
        let col = db
            .add_collection("local", "Dest", Some(root.path().to_str().unwrap()), None, None, None, None, None)
            .unwrap();
        let staging = tempfile::tempdir().unwrap();
        let land = |file: &str, name: &LandName| {
            let src = staging.path().join(file);
            std::fs::write(&src, b"fakebytes").unwrap();
            land_download(&db, col.id, "", DownloadLayout::ArtistAlbum, name, "", DownloadSource::LocalFile(src), None)
                .unwrap()
        };

        // A real (untagged) WAV, so the tag write and the ingest both run:
        // with no provider metadata the file must still index as the names
        // its folders were built from, not as a bare "02 Alive".
        let mut wav = Vec::new();
        let data_len = 4410u32 * 2;
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_len).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
        wav.extend_from_slice(&1u16.to_le_bytes()); // mono
        wav.extend_from_slice(&44100u32.to_le_bytes());
        wav.extend_from_slice(&88200u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_len.to_le_bytes());
        wav.extend(std::iter::repeat_n(0u8, data_len as usize));
        let src = staging.path().join("a.wav");
        std::fs::write(&src, &wav).unwrap();
        let song = LandName { artist: "Pearl Jam", title: "Alive", album: Some("Ten"), track_number: Some(2) };
        let out = land_download(&db, col.id, "", DownloadLayout::ArtistAlbum, &song, "", DownloadSource::LocalFile(src), None)
            .unwrap();
        assert!(root.path().join("Pearl Jam/Ten/02 Alive.wav").exists());
        let row = db.get_track_by_id(out["libraryTrackId"].as_i64().unwrap()).unwrap();
        assert_eq!(row.title, "Alive");
        assert_eq!(row.artist_name.as_deref(), Some("Pearl Jam"));
        assert_eq!(row.album_title.as_deref(), Some("Ten"));
        assert_eq!(row.track_number, Some(2));

        let video = LandName { artist: "Pearl Jam", title: "Alive (Live)", album: Some("Ten"), track_number: None };
        land("v.mp4", &video);
        assert!(root.path().join("Videos/Pearl Jam - Alive (Live).mp4").exists());
    }

    #[test]
    fn test_assistant_download_layout_reads_the_store_unless_a_subdir_is_named() {
        let dir = tempfile::tempdir().unwrap();
        // No store yet: the modal's default.
        assert_eq!(assistant_download_layout(dir.path(), ""), DownloadLayout::ArtistAlbum);
        std::fs::write(dir.path().join("app-state.json"), r#"{"downloadFolderLayout":"flat"}"#).unwrap();
        assert_eq!(assistant_download_layout(dir.path(), ""), DownloadLayout::Flat);
        std::fs::write(dir.path().join("app-state.json"), r#"{"downloadFolderLayout":"artist-album"}"#).unwrap();
        assert_eq!(assistant_download_layout(dir.path(), ""), DownloadLayout::ArtistAlbum);
        // A named subdir is where the caller wants the file: flat inside it.
        assert_eq!(assistant_download_layout(dir.path(), "Singles"), DownloadLayout::Flat);
    }

    // --- Replace ---

    /// Stand-in for the Trash: tests must not litter the real one.
    fn remove_instead_of_trash(p: &Path) -> Result<(), String> {
        std::fs::remove_file(p).map_err(|e| e.to_string())
    }

    fn resolved_file(bytes: &[u8], name: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        (dir, path)
    }

    #[test]
    fn test_stage_parks_bytes_beside_the_file_and_changes_nothing() {
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, _) = seed_local(root.path());
        let (_src_dir, src) = resolved_file(b"fLaCstagedbytes!", "download.flac");

        let out = stage_replacement(&db, track_id, "", DownloadSource::LocalFile(src.clone())).unwrap();
        let stage_id = out["stageId"].as_str().unwrap().to_string();
        assert!(stage_id.ends_with(".flac"), "stageId carries the new extension: {}", stage_id);
        assert_eq!(out["current"]["format"], json!("mp3"));
        assert_eq!(out["replacement"]["format"], json!("flac"));
        assert!(!src.exists(), "a resolved local file is moved, not copied");
        // The stage sits beside the file under a non-media name; the original
        // and the row are untouched.
        let staged = root.path().join(format!("a.{}{}", stage_id, STAGE_SUFFIX));
        assert!(staged.is_file());
        assert!(!crate::scanner::is_media_file(&staged), "a rescan must never index a stage");
        assert_eq!(std::fs::read(root.path().join("a.mp3")).unwrap(), b"x");
        assert!(db.get_track_by_id(track_id).unwrap().path.ends_with("a.mp3"));
    }

    #[test]
    fn test_confirm_with_a_new_extension_keeps_the_row_and_removes_the_old_file() {
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, _) = seed_local(root.path());
        let db = Arc::new(db);
        let (_d, src) = resolved_file(b"fLaCstagedbytes!", "download.flac");
        let staged = stage_replacement(&db, track_id, "", DownloadSource::LocalFile(src)).unwrap();
        let stage_id = staged["stageId"].as_str().unwrap();

        let out = confirm_replacement(&db, track_id, stage_id, true, &remove_instead_of_trash).unwrap();
        assert_eq!(out["replaced"], json!(true));
        assert_eq!(out["trackId"], json!(track_id), "same library row — id survives");
        assert!(!root.path().join("a.mp3").exists());
        assert_eq!(std::fs::read(root.path().join("a.flac")).unwrap(), b"fLaCstagedbytes!");
        let track = db.get_track_by_id(track_id).unwrap();
        assert!(track.path.ends_with("a.flac"), "row follows the new file: {}", track.path);
        assert_eq!(track.format.as_deref(), Some("flac"));

        // The stage is consumed: confirming again is refused.
        let err = confirm_replacement(&db, track_id, stage_id, true, &remove_instead_of_trash).unwrap_err();
        assert!(err.contains("stage again"), "got: {}", err);
    }

    #[test]
    fn test_confirm_in_a_subfolder_keeps_one_row_with_the_new_file_facts() {
        // A track below the root has a separator in its path. Written as `/`
        // (Windows stores `\`), the re-read inside confirm upserted a SECOND
        // row for the new file and left the original showing the old format
        // and size — the duplicate-with-stale-details bug.
        let root = tempfile::tempdir().unwrap();
        let db = Database::new_in_memory().unwrap();
        let col = db.add_collection("local", "Test", Some(root.path().to_str().unwrap()), None, None, None, None, None).unwrap();
        let artist = db.get_or_create_artist("The Cure").unwrap();
        std::fs::create_dir_all(root.path().join("Cure").join("Wish")).unwrap();
        std::fs::write(root.path().join("Cure").join("Wish").join("01 - Open.mp3"), b"x").unwrap();
        let stored = crate::scanner::native_relative_path("Cure/Wish/01 - Open.mp3");
        let track_id = db
            .upsert_track(&stored, "Open", Some(artist), None, None, Some(100.0), Some("mp3"), Some(1), None, Some(col.id), None)
            .unwrap();
        let db = Arc::new(db);
        let (_d, src) = resolved_file(b"fLaCstagedbytes!", "download.flac");
        let staged = stage_replacement(&db, track_id, "", DownloadSource::CopyOf(src)).unwrap();
        confirm_replacement(&db, track_id, staged["stageId"].as_str().unwrap(), false, &remove_instead_of_trash).unwrap();

        assert_eq!(db.get_track_count_for_collection(col.id).unwrap(), 1, "no second row for the new file");
        let track = db.get_track_by_id(track_id).unwrap();
        assert!(track.path.ends_with(&crate::scanner::native_relative_path("Cure/Wish/01 - Open.flac")), "path was {}", track.path);
        assert_eq!(track.format.as_deref(), Some("flac"), "the row shows the new file, not the old one");
        assert_eq!(track.file_size, Some(16));
    }

    #[test]
    fn test_confirm_with_the_same_extension_swaps_in_place() {
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, _) = seed_local(root.path());
        let db = Arc::new(db);
        let (_d, src) = resolved_file(b"ID3betterbytes..", "better.mp3");
        let staged = stage_replacement(&db, track_id, "mp3", DownloadSource::LocalFile(src)).unwrap();
        confirm_replacement(&db, track_id, staged["stageId"].as_str().unwrap(), false, &remove_instead_of_trash).unwrap();
        assert_eq!(std::fs::read(root.path().join("a.mp3")).unwrap(), b"ID3betterbytes..");
        assert_eq!(db.get_track_by_id(track_id).unwrap().id, track_id);
    }

    #[test]
    fn test_confirm_never_overwrites_a_different_file() {
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, _) = seed_local(root.path());
        let db = Arc::new(db);
        std::fs::write(root.path().join("a.flac"), b"someone else").unwrap();
        let (_d, src) = resolved_file(b"fLaCstagedbytes!", "download.flac");
        let staged = stage_replacement(&db, track_id, "", DownloadSource::LocalFile(src)).unwrap();
        let err = confirm_replacement(&db, track_id, staged["stageId"].as_str().unwrap(), true, &remove_instead_of_trash)
            .unwrap_err();
        assert!(err.contains("never overwrites"), "got: {}", err);
        assert_eq!(std::fs::read(root.path().join("a.flac")).unwrap(), b"someone else");
        assert!(root.path().join("a.mp3").exists(), "the original is untouched");
    }

    #[test]
    fn test_staging_a_copy_leaves_the_source_where_it_was() {
        // The in-app replace stages a COPY of the plugin's download: declining
        // the Replace dialog (a discard) must not cost the user that file.
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, _) = seed_local(root.path());
        let (_d, src) = resolved_file(b"fLaCstagedbytes!", "download.flac");
        let staged = stage_replacement(&db, track_id, "", DownloadSource::CopyOf(src.clone())).unwrap();
        assert!(staged["stageId"].as_str().unwrap().ends_with(".flac"), "extension taken from the source");
        assert_eq!(std::fs::read(&src).unwrap(), b"fLaCstagedbytes!", "the source is untouched");
        discard_replacement(&db, track_id, staged["stageId"].as_str().unwrap()).unwrap();
        assert!(src.is_file(), "and still there after a discard");
    }

    #[test]
    fn test_patient_displace_retries_until_the_file_is_released() {
        // The playing file is let go of a moment after the player is told to;
        // the swap waits that moment out instead of failing on the first try.
        let calls = std::cell::Cell::new(0);
        let held_twice = |_: &Path| {
            calls.set(calls.get() + 1);
            if calls.get() < 3 { Err("in use".to_string()) } else { Ok(()) }
        };
        retry_displace(Path::new("x"), &held_twice, 5, std::time::Duration::ZERO).unwrap();
        assert_eq!(calls.get(), 3);

        calls.set(0);
        let held = |_: &Path| {
            calls.set(calls.get() + 1);
            Err("in use".to_string())
        };
        let err = retry_displace(Path::new("x"), &held, 4, std::time::Duration::ZERO).unwrap_err();
        assert_eq!(err, "in use", "the last error is the one reported");
        assert_eq!(calls.get(), 4, "bounded");
    }

    #[test]
    fn test_discard_removes_only_the_stage_and_is_idempotent() {
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, _) = seed_local(root.path());
        let (_d, src) = resolved_file(b"fLaCstagedbytes!", "download.flac");
        let staged = stage_replacement(&db, track_id, "", DownloadSource::LocalFile(src)).unwrap();
        let stage_id = staged["stageId"].as_str().unwrap();
        assert_eq!(discard_replacement(&db, track_id, stage_id).unwrap()["discarded"], json!(true));
        assert_eq!(discard_replacement(&db, track_id, stage_id).unwrap()["discarded"], json!(false));
        assert!(root.path().join("a.mp3").exists());
    }

    #[test]
    fn test_stage_ids_cannot_name_other_files() {
        let root = tempfile::tempdir().unwrap();
        let (db, track_id, _) = seed_local(root.path());
        for bad in ["../../etc/passwd", "abcdef", "abcdef.fl/ac", "zzzzzz.flac", "abc.flac", "abcdef.toolongext"] {
            let err = discard_replacement(&db, track_id, bad).unwrap_err();
            assert!(err.contains("invalid stageId"), "{} → {}", bad, err);
        }
    }

    #[test]
    fn test_plan_hash_pins_the_exact_moves() {
        let a = PlannedMove { track_id: 1, title: "t".into(), from: "/a".into(), to: "/b".into(), to_rel: "b".into() };
        let b = PlannedMove { track_id: 1, title: "t".into(), from: "/a".into(), to: "/c".into(), to_rel: "c".into() };
        assert_ne!(plan_hash(&[a]), plan_hash(&[b]));
    }

    #[test]
    fn test_validate_filename() {
        assert!(validate_filename("cover.jpg").is_ok());
        assert!(validate_filename("Song Title.lrc").is_ok());
        assert!(validate_filename("").is_err());
        assert!(validate_filename(".hidden").is_err());
        assert!(validate_filename("a/b.txt").is_err());
        assert!(validate_filename("a\\b.txt").is_err());
        assert!(validate_filename("a..b").is_err());
        assert!(validate_filename(&"x".repeat(300)).is_err());
    }
    // --- Importing likes and plays ---

    const NOW: i64 = 1_767_000_000;

    #[test]
    fn test_like_imports_trim_default_and_keep_times() {
        let body = json!({ "items": [
            { "title": "  So What ", "artistName": " Miles Davis" },
            { "title": "Hurt", "artistName": "Johnny Cash", "liked": -1, "updatedAt": 1_600_000_000 },
        ]});
        let items = parse_like_imports(&body, NOW).unwrap();
        assert_eq!(items[0].title, "So What");
        assert_eq!(items[0].artist_name.as_deref(), Some("Miles Davis"));
        assert_eq!((items[0].liked, items[0].updated_at), (1, None));
        assert_eq!((items[1].liked, items[1].updated_at), (-1, Some(1_600_000_000)));
    }

    #[test]
    fn test_like_imports_refuse_the_whole_call_naming_the_item() {
        let bad = |item: Value| parse_like_imports(&json!({ "items": [{ "title": "A", "artistName": "B" }, item] }), NOW).unwrap_err();
        assert!(bad(json!({ "title": " ", "artistName": "B" })).contains("items[1].title"));
        assert!(bad(json!({ "title": "A" })).contains("items[1].artistName"));
        assert!(bad(json!({ "title": "A", "artistName": "B", "liked": 0 })).contains("items[1].liked"));
        assert!(bad(json!({ "title": "A", "artistName": "B", "updatedAt": 1.5 })).contains("unix seconds"));
        assert!(bad(json!({ "title": "A", "artistName": "B", "updatedAt": -3 })).contains("unix seconds"));
        assert!(bad(json!({ "title": "A", "artistName": "B", "updatedAt": NOW * 1000 })).contains("in the future"));
        assert!(bad(json!("A – B")).contains("items[1] must be an object"));
    }

    #[test]
    fn test_import_items_must_be_a_bounded_non_empty_array() {
        assert!(parse_like_imports(&json!({}), NOW).unwrap_err().contains("array"));
        assert!(parse_like_imports(&json!({ "items": [] }), NOW).unwrap_err().contains("empty"));
        let many: Vec<Value> = (0..=MAX_IMPORT_ITEMS).map(|i| json!({ "title": format!("t{}", i), "artistName": "a" })).collect();
        assert!(parse_play_imports(&json!({ "items": many }), NOW).unwrap_err().contains("at most 500"));
    }

    #[test]
    fn test_play_imports_need_a_time_and_allow_clock_slack() {
        let ok = parse_play_imports(&json!({ "items": [{ "title": "T", "artistName": "A", "playedAt": NOW + 60 }] }), NOW).unwrap();
        assert_eq!(ok, vec![PlayImport { title: "T".into(), artist_name: "A".into(), played_at: NOW + 60 }]);
        let missing = parse_play_imports(&json!({ "items": [{ "title": "T", "artistName": "A" }] }), NOW).unwrap_err();
        assert!(missing.contains("items[0].playedAt is required"));
        let ahead = parse_play_imports(&json!({ "items": [{ "title": "T", "artistName": "A", "playedAt": NOW + 3600 }] }), NOW).unwrap_err();
        assert!(ahead.contains("in the future"));
    }

}
