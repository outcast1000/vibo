// Auto-split from commands.rs. See commands/mod.rs for shared types & helpers.
use super::*;

// --- Collection commands ---

/// Plugin-side cleanup of something a plugin put inside a local collection —
/// the leftovers of a failed or cancelled download. Trash (permanent delete on a
/// network share, which has no Recycle Bin — same rule as `delete_tracks`), then
/// drop any library rows under the path so a scan that already ran can't leave
/// ghosts. The safety checks are the assistant write layer's: textual
/// (`parse_relative_dir` — no absolute, no `..`) and filesystem (`ensure_within_root`
/// — symlinks resolved). The collection root itself is refused outright.
#[tauri::command]
pub async fn plugin_trash_collection_path(
    app: AppHandle,
    state: State<'_, AppState>,
    collection_id: i64,
    relative_path: String,
) -> Result<DeleteTracksResult, String> {
    let db = state.db.clone();
    // async + spawn_blocking: trash::delete round-trips through the OS.
    run_blocking(move || -> Result<_, String> {
        let collection = db.get_collection_by_id(collection_id).map_err(|e| e.to_string())?;
        if collection.kind != "local" {
            return Err("only local collections have files to remove".to_string());
        }
        let root_str = collection.path.ok_or("collection has no folder")?;
        let root = std::path::Path::new(&root_str);
        let rel = crate::assistant_write::parse_relative_dir(&relative_path)?;
        if rel.as_os_str().is_empty() {
            return Err("refusing to remove the collection root itself".to_string());
        }
        let target = root.join(&rel);
        crate::assistant_write::ensure_within_root(root, &target)?;
        if !target.exists() {
            return Err(format!("{} does not exist", target.display()));
        }
        let was_dir = target.is_dir();
        if crate::models::is_network_path(&root_str) {
            if was_dir {
                std::fs::remove_dir_all(&target).map_err(|e| e.to_string())?;
            } else {
                std::fs::remove_file(&target).map_err(|e| e.to_string())?;
            }
        } else {
            trash::delete(&target).map_err(|e| format!("failed to move {} to trash: {}", target.display(), e))?;
        }
        // Local tracks store their path RELATIVE to the collection root (see
        // `PATH_EXPR`), so the library side matches on `rel`, not the full path.
        let rel_str = rel.to_string_lossy().to_string();
        let removed = if was_dir {
            db.delete_tracks_under_dir(collection_id, &rel_str).map_err(|e| e.to_string())?
        } else {
            db.delete_track_at_path(collection_id, &rel_str).map_err(|e| e.to_string())?.into_iter().collect()
        };
        log::info!("plugin removed {} from collection {} ({} library rows dropped)", target.display(), collection_id, removed.len());
        // Reported in `delete_tracks`' shape, with paths as the rows and the
        // queue hold them (PATH_EXPR's `file://<root>/<rel>`), so the frontend
        // can run the same follow-up as the app's own Delete. A trashed file no
        // row owned (a queue entry outside the library) is reported too.
        let uri = |rel: &str| format!("file://{}/{}", root_str, rel);
        let mut deleted_paths: Vec<String> = removed.iter().map(|(_, p)| uri(p)).collect();
        if !was_dir && removed.is_empty() {
            deleted_paths.push(uri(&rel_str));
        }
        for (id, p) in &removed {
            let _ = app.emit("track-removed", serde_json::json!({ "trackId": id, "path": uri(p) }));
        }
        Ok(DeleteTracksResult { deleted_ids: removed.into_iter().map(|(id, _)| id).collect(), deleted_paths, failures: Vec::new() })
    })
    .await
}

#[tauri::command]
pub async fn add_collection(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: String,
    name: String,
    path: Option<String>,
    url: Option<String>,
    username: Option<String>,
    password: Option<String>,
) -> Result<Collection, String> {
    // async + spawn_blocking: the subsonic arm probes the server (1-2 network
    // round-trips) and the manifest arm fetches + parses the manifest before
    // creating anything — run inline these froze the webview for the whole
    // handshake. The heavy scan/sync itself already runs on its own thread.
    with_db(&state, move |db| -> Result<_, String> {
    match kind.as_str() {
        "local" => {
            let folder_path = path.as_deref().ok_or("Path is required for local collections")?;
            let collection = db
                .add_collection("local", &name, Some(folder_path), None, None, None, None, None)
                .map_err(|e| e.to_string())?;
            let collection_id = collection.id;

            // Start background scan
            let db = db.clone();
            let scan_path = folder_path.to_string();
            let collection_name = collection.name.clone();
            let track_count_before = db.get_track_count_for_collection(collection_id).unwrap_or(0);
            thread::spawn(move || {
                let start = std::time::Instant::now();
                let scanned = scanner::scan_folder(&db, &scan_path, Some(collection_id), false, |step| {
                    let _ = app.emit(
                        "scan-progress",
                        ScanProgress::from_step(scan_path.clone(), collection_name.clone(), ScanMode::First, step, collection_id),
                    );
                });
                let removed_tracks = match scanned {
                    Ok(removed) => removed,
                    Err(e) => {
                        // Index whatever a walk cut short did ingest.
                        let _ = db.rebuild_fts();
                        let _ = db.recompute_counts();
                        let _ = db.reconcile_track_likes_from_entity_likes();
                        let _ = db.update_collection_sync_error(collection_id, &e);
                        let _ = app.emit("sync-error", serde_json::json!({ "collectionId": collection_id, "error": e }));
                        return;
                    }
                };
                let _ = db.rebuild_fts();
                let _ = db.recompute_counts();
                let _ = db.reconcile_track_likes_from_entity_likes();
                let _ = db.update_collection_synced(collection_id, start.elapsed().as_secs_f64());
                let track_count_after = db.get_track_count_for_collection(collection_id).unwrap_or(0);
                let new_tracks = (track_count_after - track_count_before).max(0);
                let _ = app.emit("scan-complete", serde_json::json!({
                    "folder": scan_path,
                    "collectionName": collection_name,
                    "collectionId": collection_id,
                    "newTracks": new_tracks,
                    "removedTracks": removed_tracks,
                }));
            });

            Ok(collection)
        }
        "subsonic" => {
            // Fields first: finding the server can take seconds.
            let typed_url = url.as_deref().ok_or("URL is required for subsonic collections")?;
            let user = username.as_deref().ok_or("Username is required for subsonic collections")?;
            let pass = password.as_deref().ok_or("Password is required for subsonic collections")?;
            let server_url =
                resolve_server_url_announced(&app, typed_url, crate::user_url::ServerApi::Subsonic);
            let server_url = server_url.as_str();

            // Test connection and determine auth method
            let client = SubsonicClient::new(server_url, user, pass)
                .map_err(|e| format!("Failed to connect: {}", e))?;

            let collection = db
                .add_collection(
                    "subsonic",
                    &name,
                    None,
                    Some(server_url),
                    Some(user),
                    Some(&client.password_token),
                    client.salt.as_deref(),
                    Some(&client.auth_method),
                )
                .map_err(|e| e.to_string())?;

            let collection_id = collection.id;
            let collection_name = collection.name.clone();

            // Start background sync
            let db = db.clone();
            let creds_url = server_url.to_string();
            let creds_user = user.to_string();
            let creds_token = client.password_token.clone();
            let creds_salt = client.salt.clone();
            let creds_method = client.auth_method.clone();

            let track_count_before = db.get_track_count_for_collection(collection_id).unwrap_or(0);
            thread::spawn(move || {
                let client = SubsonicClient::from_stored(
                    &creds_url,
                    &creds_user,
                    &creds_token,
                    creds_salt.as_deref(),
                    &creds_method,
                );
                let _ = app.emit(
                    "sync-progress",
                    SyncProgress {
                        collection: collection_name.clone(),
                        synced: 0,
                        total: 0,
                        collection_id,
                    },
                );
                match crate::sync::sync_collection(&db, &client, collection_id, |synced, total| {
                    let _ = app.emit(
                        "sync-progress",
                        SyncProgress {
                            collection: collection_name.clone(),
                            synced,
                            total,
                            collection_id,
                        },
                    );
                }) {
                    Ok(removed_tracks) => {
                        let track_count_after = db.get_track_count_for_collection(collection_id).unwrap_or(0);
                        let new_tracks = (track_count_after - track_count_before).max(0);
                        let _ = app.emit(
                            "sync-complete",
                            serde_json::json!({
                                "collectionId": collection_id,
                                "newTracks": new_tracks,
                                "removedTracks": removed_tracks,
                            }),
                        );
                    }
                    Err(e) => {
                        log::error!("Sync failed for collection {}: {}", collection_id, e);
                        let _ = db.update_collection_sync_error(collection_id, &e);
                        let _ = app.emit(
                            "sync-error",
                            serde_json::json!({ "collectionId": collection_id, "error": e }),
                        );
                    }
                }
            });

            Ok(collection)
        }
        "jellyfin" => {
            // Fields first: finding the server can take seconds.
            let typed_url = url.as_deref().ok_or("URL is required for Jellyfin collections")?;
            let user = username.as_deref().map(str::trim).filter(|u| !u.is_empty())
                .ok_or("Username is required for Jellyfin collections")?;
            // Jellyfin allows an empty password; send what was typed.
            let pass = password.as_deref().unwrap_or("");
            let server_url =
                resolve_server_url_announced(&app, typed_url, crate::user_url::ServerApi::Jellyfin);

            // Sign in first: a wrong URL or password fails here and nothing is
            // created. Only the access token is stored, never the password.
            let client = crate::jellyfin::JellyfinClient::authenticate(&server_url, user, pass)
                .map_err(|e| format!("Failed to connect: {}", e))?;

            let collection = db
                .add_collection(
                    "jellyfin",
                    &name,
                    None,
                    Some(&server_url),
                    Some(user),
                    Some(client.token()),
                    Some(client.user_id()),
                    Some(crate::jellyfin::AUTH_METHOD),
                )
                .map_err(|e| e.to_string())?;
            let collection_id = collection.id;
            let collection_name = collection.name.clone();
            let sync_db = db.clone();
            thread::spawn(move || {
                super::run_jellyfin_sync(&sync_db, &app, &client, collection_id, &collection_name);
            });
            Ok(collection)
        }
        "manifest" => {
            // Scheme only: the trailing slash decides how relative track refs resolve.
            let manifest_url = crate::user_url::assume_scheme(
                url.as_deref().ok_or("URL is required for manifest collections")?,
            );
            let manifest_url = manifest_url.as_str();

            // Validate by fetching + parsing the manifest BEFORE creating anything.
            // A bad / unreachable URL or malformed JSON fails here and propagates to
            // the UI, so we never leave a dead, empty collection behind.
            let (manifest, etag, last_modified) = match crate::manifest_sync::fetch_manifest(manifest_url, None, None)? {
                crate::manifest_sync::FetchOutcome::Fetched { manifest, etag, last_modified } => (manifest, etag, last_modified),
                crate::manifest_sync::FetchOutcome::NotModified => return Err("Manifest could not be fetched".to_string()),
            };

            let collection = db
                .add_collection("manifest", &name, None, Some(manifest_url), None, None, None, None)
                .map_err(|e| e.to_string())?;
            let collection_id = collection.id;
            let collection_name = collection.name.clone();

            // Manifest sources are remote and change over time, so subscribe them
            // to the generic auto-update loop by default (daily). The user can
            // adjust the cadence or disable it in Settings > Collections.
            let _ = db.update_collection(collection_id, &name, true, 1440, true);
            // Store the HTTP validators so the next resync can do a conditional GET.
            let _ = db.set_manifest_http_cache(collection_id, etag.as_deref(), last_modified.as_deref());

            // Ingest the already-validated manifest in the background (DB work +
            // progress events) so the command returns promptly. Distinct name:
            // this arm still reads `db` after the spawn (the re-read below).
            let ingest_db = db.clone();
            let base_url = manifest_url.to_string();
            let track_count_before = ingest_db.get_track_count_for_collection(collection_id).unwrap_or(0);
            thread::spawn(move || {
                let _ = app.emit(
                    "sync-progress",
                    SyncProgress { collection: collection_name.clone(), synced: 0, total: 0, collection_id },
                );
                match crate::manifest_sync::ingest_manifest(&ingest_db, &manifest, collection_id, &base_url, |synced, total| {
                    let _ = app.emit(
                        "sync-progress",
                        SyncProgress { collection: collection_name.clone(), synced, total, collection_id },
                    );
                }) {
                    Ok(removed_tracks) => {
                        let track_count_after = ingest_db.get_track_count_for_collection(collection_id).unwrap_or(0);
                        let new_tracks = (track_count_after - track_count_before).max(0);
                        let _ = app.emit(
                            "sync-complete",
                            serde_json::json!({
                                "collectionId": collection_id,
                                "newTracks": new_tracks,
                                "removedTracks": removed_tracks,
                            }),
                        );
                    }
                    Err(e) => {
                        log::error!("Sync failed for manifest collection {}: {}", collection_id, e);
                        let _ = ingest_db.update_collection_sync_error(collection_id, &e);
                        let _ = app.emit(
                            "sync-error",
                            serde_json::json!({ "collectionId": collection_id, "error": e }),
                        );
                    }
                }
            });

            // Re-read so the returned collection reflects the auto-update defaults.
            db.get_collection_by_id(collection_id).map_err(|e| e.to_string())
        }
        "seed" => {
            #[cfg(debug_assertions)]
            {
                let collection = db
                    .add_collection("seed", &name, None, None, None, None, None, None)
                    .map_err(|e| e.to_string())?;
                crate::seed::seed_database(db, collection.id, 50, 200, 2000)?;
                Ok(collection)
            }
            #[cfg(not(debug_assertions))]
            {
                Err("Seed collections are only available in debug mode".to_string())
            }
        }
        _ => Err(format!("Unknown collection kind: {}", kind)),
    }
    })
    .await
}

#[tauri::command]
pub fn remove_collection(state: State<'_, AppState>, collection_id: i64) -> Result<(), String> {
    // A Jellyfin collection's token is a live session on the server. Read it
    // before the row goes, end it only once the row is gone — a failed delete
    // must leave the collection with a token that still works.
    let jellyfin_session = state
        .db
        .get_collection_by_id(collection_id)
        .ok()
        .filter(|c| c.kind == "jellyfin")
        .and_then(|_| super::jellyfin_client_for(&state.db, collection_id).ok());
    state
        .db
        .remove_collection(collection_id)
        .map_err(|e| e.to_string())?;
    if let Some(client) = jellyfin_session {
        // Off this thread: it's a network call.
        std::thread::spawn(move || client.logout());
    }
    let _ = state.db.rebuild_fts();
    let _ = state.db.recompute_counts();
    Ok(())
}

#[tauri::command]
pub async fn get_collections(state: State<'_, AppState>) -> Result<Vec<Collection>, String> {
    with_db(&state, move |db| -> Result<_, String> {
        let mut collections = db.get_collections().map_err(|e| e.to_string())?;
        // Remember the share each network collection is on while it is
        // mounted, so `connect_drive` can mount it again once it isn't.
        for c in collections.iter_mut().filter(|c| c.kind == "local" && c.is_network) {
            let Some(url) = c.path.as_deref().and_then(crate::models::network_share_url) else { continue };
            if c.mount_source.as_deref() != Some(url.as_str()) {
                if let Err(e) = db.set_collection_mount_source(c.id, &url) {
                    log::warn!("Failed to record the share of collection {}: {}", c.id, e);
                }
                c.mount_source = Some(url);
            }
        }
        Ok(collections)
    })
    .await
}

/// How long `connect_drive` waits for the share to appear: long enough for a
/// password dialog the user has to answer.
const CONNECT_DRIVE_WAIT: std::time::Duration = std::time::Duration::from_secs(90);

/// The local collection `path` belongs to (its folder, or a file inside it)
/// that has a recorded share. The deepest folder wins.
fn collection_with_share(collections: &[Collection], path: &str) -> Option<(String, String)> {
    let target = std::path::Path::new(path);
    collections
        .iter()
        .filter(|c| c.kind == "local")
        .filter_map(|c| Some((c.path.clone()?, c.mount_source.clone()?)))
        .filter(|(folder, _)| target.starts_with(folder))
        .max_by_key(|(folder, _)| folder.len())
}

/// Whether `path` is in a collection Vibo knows the share of.
pub(crate) fn collection_has_share(collections: &[Collection], path: &str) -> bool {
    collection_with_share(collections, path).is_some()
}

/// Mount the network share a collection lives on, for a drive that isn't
/// connected: hands the recorded `smb://…` address to macOS (the Finder does
/// the mounting, with the password from the keychain, or asks for one) and
/// waits until the collection's folder can be read. `path` is the collection
/// folder or a file in it. The address only ever comes from the database —
/// a caller can't name what gets opened.
#[tauri::command]
pub async fn connect_drive(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let db = state.db.clone();
    run_blocking(move || -> Result<(), String> {
        let collections = db.get_collections().map_err(|e| e.to_string())?;
        let (folder, url) = collection_with_share(&collections, &path)
            .ok_or("Vibo doesn’t know which network share this folder is on — connect it in the Finder (Go → Connect to Server)")?;
        if crate::local_file_status::folder_unreachable_reason(&folder).is_none() {
            return Ok(());
        }
        if !cfg!(target_os = "macos") {
            return Err("Connecting a drive from Vibo works on macOS only".into());
        }
        if !crate::models::is_mountable_share_url(&url) {
            return Err(format!("Can’t connect “{url}” — it isn’t a network share address"));
        }
        log::info!("Connecting {} for {}", url, folder);
        let status = std::process::Command::new("/usr/bin/open")
            .arg(&url)
            .status()
            .map_err(|e| format!("Couldn’t ask macOS to connect {url}: {e}"))?;
        if !status.success() {
            return Err(format!("macOS couldn’t open {url}"));
        }
        let start = std::time::Instant::now();
        while start.elapsed() < CONNECT_DRIVE_WAIT {
            std::thread::sleep(std::time::Duration::from_millis(500));
            if crate::local_file_status::folder_unreachable_reason(&folder).is_none() {
                log::info!("Connected {} after {:.1}s", url, start.elapsed().as_secs_f64());
                return Ok(());
            }
        }
        log::warn!("{} didn't appear at {} within {:?}", url, folder, CONNECT_DRIVE_WAIT);
        Err(format!(
            "{url} didn’t show up at {folder}. If the Finder connected it under another name (like “other-1”), \
             eject it, then try again."
        ))
    })
    .await
}

#[tauri::command]
pub async fn get_collection_stats(state: State<'_, AppState>) -> Result<Vec<CollectionStats>, String> {
    with_db(&state, move |db| db.get_collection_stats()).await
}

#[tauri::command]
pub fn update_collection(
    state: State<'_, AppState>,
    collection_id: i64,
    name: String,
    auto_update: bool,
    auto_update_interval_mins: i64,
    enabled: bool,
) -> Result<(), String> {
    state
        .db
        .update_collection(collection_id, &name, auto_update, auto_update_interval_mins, enabled)
        .map_err(|e| e.to_string())?;
    state.db.rebuild_fts().map_err(|e| e.to_string())?;
    state.db.recompute_counts().map_err(|e| e.to_string())
}

/// Result of `update_server_connection`: the saved collection, plus the
/// location prefixes it moved between (equal when only credentials changed) so
/// the frontend can re-point queue entries, which live outside the database.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerConnectionUpdate {
    pub collection: Collection,
    pub old_prefix: String,
    pub new_prefix: String,
    pub playlist_entries_moved: usize,
}

/// Change a media-server collection's (Subsonic or Jellyfin) server URL /
/// username / password. The new settings are verified against the server
/// before anything is saved, so a typo can't leave the collection pointing
/// nowhere. `password: None` (or empty) keeps the stored credential: a Subsonic
/// token is md5(password + salt), so it stays valid under a new URL or username
/// as long as the password is the same; a Jellyfin access token stays valid
/// under a new URL for the same server, but belongs to one user — changing the
/// Jellyfin username needs the password.
/// [`crate::user_url::resolve_server_url`], telling the connect dialog what it
/// waits on through `server-connect-step` events: `{ step: "probe", url }`
/// before each address is asked (one that doesn't answer costs up to 8s),
/// then `{ step: "sign-in", url }` with the address the sign-in will use. The
/// url carries no `user:pass@`. Presentation only — the dialog listens while
/// it is busy.
fn resolve_server_url_announced(app: &AppHandle, url: &str, api: crate::user_url::ServerApi) -> String {
    let emit = |step: &str, url: &str| {
        let _ = app.emit(
            "server-connect-step",
            serde_json::json!({ "step": step, "url": crate::user_url::without_userinfo(url) }),
        );
    };
    let resolved = crate::user_url::resolve_server_url(url, api, |candidate| emit("probe", candidate));
    emit("sign-in", &resolved);
    resolved
}

/// A server connection that answered: the client to store (or drop).
enum VerifiedConnection {
    Subsonic(SubsonicClient),
    /// `signed_in_again`: the client holds a fresh token from a new sign-in
    /// (not the stored one), whose session the caller must store or end.
    Jellyfin { client: crate::jellyfin::JellyfinClient, signed_in_again: bool },
}

/// Check new connection settings for a server collection without saving them:
/// the URL normalized, the username required, then a sign-in — with the typed
/// password, or the stored credential when none was typed. Shared by Save
/// (`update_server_connection`) and the edit dialog's Test.
fn verify_server_connection(
    app: &AppHandle,
    db: &crate::db::Database,
    collection: &crate::models::Collection,
    url: &str,
    username: &str,
    password: Option<&str>,
) -> Result<(super::ServerKind, String, String, VerifiedConnection), String> {
    let kind = super::ServerKind::of_kind(&collection.kind).ok_or_else(|| {
        format!("Connection settings are not editable for '{}' collections", collection.kind)
    })?;
    // Fields first: finding the server can take seconds.
    let username = username.trim().to_string();
    if url.trim().is_empty() {
        return Err("Server URL is required".to_string());
    }
    if username.is_empty() {
        return Err("Username is required".to_string());
    }
    let url = resolve_server_url_announced(app, url, match kind {
        super::ServerKind::Subsonic => crate::user_url::ServerApi::Subsonic,
        super::ServerKind::Jellyfin => crate::user_url::ServerApi::Jellyfin,
    });
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Server URL must start with http:// or https://".to_string());
    }
    let new_password = password.filter(|p| !p.is_empty());

    let verified = match kind {
        super::ServerKind::Subsonic => {
            let client = match new_password {
                Some(pass) => SubsonicClient::new(&url, &username, pass)
                    .map_err(|e| format!("Failed to connect: {}", e))?,
                None => {
                    let creds = db.get_collection_credentials(collection.id).map_err(|e| e.to_string())?;
                    let client = SubsonicClient::from_stored(
                        &url,
                        &username,
                        &creds.password_token,
                        creds.salt.as_deref(),
                        &creds.auth_method,
                    );
                    client.ping().map_err(|e| {
                        format!("Failed to connect with the saved password: {} — enter the password to re-authenticate", e)
                    })?;
                    client
                }
            };
            VerifiedConnection::Subsonic(client)
        }
        super::ServerKind::Jellyfin => {
            let same_user = collection.username.as_deref() == Some(username.as_str());
            let (client, signed_in_again) = match new_password {
                Some(pass) => (
                    crate::jellyfin::JellyfinClient::authenticate(&url, &username, pass)
                        .map_err(|e| format!("Failed to connect: {}", e))?,
                    true,
                ),
                // Another user with no password typed: a Jellyfin account may
                // have none, so try the empty one before asking for it.
                None if !same_user => (
                    crate::jellyfin::JellyfinClient::authenticate(&url, &username, "").map_err(|e| {
                        format!("Enter the password to sign in as a different Jellyfin user ({})", e)
                    })?,
                    true,
                ),
                None => {
                    let creds = db.get_collection_credentials(collection.id).map_err(|e| e.to_string())?;
                    let user_id = creds.salt.as_deref().ok_or("Enter the password to sign in again")?;
                    let client = crate::jellyfin::JellyfinClient::from_stored(&url, &creds.password_token, user_id);
                    // It answered: re-ask what it is (the address may be new).
                    client.refresh_flavor();
                    client.ping().map_err(|e| {
                        // A sign-in belongs to one server: a new address that is
                        // a different server refuses it like a wrong password.
                        if collection.url.as_deref() != Some(url.as_str()) {
                            format!("The saved sign-in doesn't work at the new address ({}) — enter the password to sign in there", e)
                        } else {
                            format!("Failed to connect with the saved sign-in: {} — enter the password to sign in again", e)
                        }
                    })?;
                    (client, false)
                }
            };
            VerifiedConnection::Jellyfin { client, signed_in_again }
        }
    };
    Ok((kind, url, username, verified))
}

#[tauri::command]
pub async fn update_server_connection(
    app: AppHandle,
    state: State<'_, AppState>,
    collection_id: i64,
    url: String,
    username: String,
    password: Option<String>,
) -> Result<ServerConnectionUpdate, String> {
    // async + spawn_blocking: verifying pings the server.
    with_db(&state, move |db| -> Result<_, String> {
        let collection = db.get_collection_by_id(collection_id).map_err(|e| e.to_string())?;
        let (kind, url, username, verified) =
            verify_server_connection(&app, db, &collection, &url, &username, password.as_deref())?;
        let creds = db.get_collection_credentials(collection_id).map_err(|e| e.to_string())?;

        match verified {
            VerifiedConnection::Subsonic(client) => {
                db.update_collection_connection(
                    collection_id,
                    &url,
                    &username,
                    &client.password_token,
                    client.salt.as_deref(),
                    &client.auth_method,
                )
                .map_err(|e| e.to_string())?;
            }
            VerifiedConnection::Jellyfin { client, signed_in_again } => {
                db.update_collection_connection(
                    collection_id,
                    &url,
                    &username,
                    client.token(),
                    Some(client.user_id()),
                    crate::jellyfin::AUTH_METHOD,
                )
                .map_err(|e| e.to_string())?;
                // The sign-in or ping just asked what the server is: save it.
                crate::jellyfin::remember_server_flavor(db, collection_id, &client);
                // The new token is stored: end the old session so it doesn't stay
                // valid in the user's device list. Only now — a failed write must
                // leave the stored token working.
                if signed_in_again {
                    if let Some(old_user) = creds.salt.as_deref() {
                        let old_url = collection.url.clone().unwrap_or_default();
                        let old = crate::jellyfin::JellyfinClient::from_stored(&old_url, &creds.password_token, old_user);
                        std::thread::spawn(move || old.logout());
                    }
                }
            }
        }

        let old_prefix = kind.location_prefix(collection.url.as_deref().unwrap_or_default());
        let new_prefix = kind.location_prefix(&url);
        let playlist_entries_moved = if old_prefix != new_prefix {
            db.rewrite_playlist_source_prefix(&old_prefix, &new_prefix).map_err(|e| e.to_string())?
        } else {
            0
        };
        log::info!(
            "{} collection {} connection updated ({} -> {}, {} playlist entries moved)",
            kind.kind(), collection_id, old_prefix, new_prefix, playlist_entries_moved
        );

        Ok(ServerConnectionUpdate {
            collection: db.get_collection_by_id(collection_id).map_err(|e| e.to_string())?,
            old_prefix,
            new_prefix,
            playlist_entries_moved,
        })
    })
    .await
}

/// Async because the start isn't free: the collection read, and for Jellyfin
/// building the client — which can probe the server for up to 5s. A sync
/// command would run all of that on the main thread.
#[tauri::command]
pub async fn resync_collection(
    app: AppHandle,
    state: State<'_, AppState>,
    collection_id: i64,
    full: Option<bool>,
) -> Result<(), String> {
    let resyncing = state.resyncing_collections.clone();
    with_db(&state, move |db| -> Result<(), String> {
        let collection = db.get_collection_by_id(collection_id).map_err(|e| e.to_string())?;
        run_collection_resync(db.clone(), app, collection, resyncing, full.unwrap_or(false))
    })
    .await
}

// --- Connection test commands ---

/// Test a server collection's connection. With `url` (+ `username`,
/// `password`) it tests those unsaved settings the way Save would — the typed
/// password, else the stored credential — and saves nothing; without, the
/// saved settings, recording the outcome as the collection's sync status.
#[tauri::command]
pub async fn test_collection_connection(
    app: AppHandle,
    state: State<'_, AppState>,
    collection_id: i64,
    url: Option<String>,
    username: Option<String>,
    password: Option<String>,
) -> Result<String, String> {
    // async + spawn_blocking: pings the server — a slow/unreachable host froze
    // the webview for the whole timeout when this ran inline.
    with_db(&state, move |db| -> Result<_, String> {
        let collection = db
            .get_collection_by_id(collection_id)
            .map_err(|e| e.to_string())?;

        if let Some(url) = url {
            let username = username.unwrap_or_default();
            let (_, url, _, verified) =
                verify_server_connection(&app, db, &collection, &url, &username, password.as_deref())?;
            // A test sign-in's token is never stored: end its session at once.
            if let VerifiedConnection::Jellyfin { client, signed_in_again: true } = verified {
                client.logout();
            }
            return Ok(format!("Connected successfully to {}", url));
        }

        let result = match collection.kind.as_str() {
            "subsonic" => {
                let creds = db
                    .get_collection_credentials(collection_id)
                    .map_err(|e| e.to_string())?;
                let client = SubsonicClient::from_stored(
                    &creds.url,
                    &creds.username,
                    &creds.password_token,
                    creds.salt.as_deref(),
                    &creds.auth_method,
                );
                client.ping().map_err(|e| format!("{}", e))?;
                Ok("Connected successfully".to_string())
            }
            "jellyfin" => {
                super::jellyfin_client_for(db, collection_id)?
                    .ping()
                    .map_err(|e| format!("{}", e))?;
                Ok("Connected successfully".to_string())
            }
            _ => Err(format!("Connection test not supported for '{}' collections", collection.kind)),
        };

        match &result {
            Ok(_) => { let _ = db.clear_collection_sync_error(collection_id); }
            Err(e) => { let _ = db.update_collection_sync_error(collection_id, e); }
        }

        result
    })
    .await
}

#[tauri::command]
pub async fn subsonic_test_connection(
    app: AppHandle,
    url: String,
    username: String,
    password: String,
) -> Result<String, String> {
    log::info!("subsonic_test_connection called with url: {}", url);
    // async + spawn_blocking: SubsonicClient::new probes the server inline.
    run_blocking(move || -> Result<_, String> {
        let url = resolve_server_url_announced(&app, &url, crate::user_url::ServerApi::Subsonic);
        SubsonicClient::new(&url, &username, &password).map_err(|e| format!("{}", e))?;
        Ok(format!("Connected successfully to {}", url))
    })
    .await
}

/// What kind of server is at `url` (the Add Server dialog's auto-detection).
/// Asks without credentials — see `server_detect.rs`.
#[tauri::command]
pub async fn detect_media_server(url: String) -> Result<crate::server_detect::DetectedServer, String> {
    run_blocking(move || crate::server_detect::detect_typed(&url)).await
}

/// Check a Jellyfin URL + sign-in before adding it (the Add Server dialog's
/// Test button). Signs in for real — Jellyfin has no credential check that
/// doesn't — and drops the token; `add_collection` signs in again.
#[tauri::command]
pub async fn jellyfin_test_connection(
    app: AppHandle,
    url: String,
    username: String,
    password: String,
) -> Result<String, String> {
    run_blocking(move || -> Result<_, String> {
        let url = resolve_server_url_announced(&app, &url, crate::user_url::ServerApi::Jellyfin);
        let client = crate::jellyfin::JellyfinClient::authenticate(&url, username.trim(), &password)
            .map_err(|e| format!("{}", e))?;
        // The test's token is never used: end its session at once.
        client.logout();
        Ok(format!("Connected successfully to {}", url))
    })
    .await
}

// --- Publish a music source (export bundle / publish to server) ---

/// Resolve a publish selection — a whole collection (`collection_id`) or an
/// explicit set of track ids — to local-file `PublishTrack`s plus the titles
/// of skipped remote/missing tracks. Shared by the static exporter
/// (`export_music_source`) and the publish-to-server path (`publish_to_server`)
/// so there is exactly one resolution behavior.
pub(crate) fn resolve_publish_tracks(
    state: &AppState,
    track_ids: Option<Vec<i64>>,
    collection_id: Option<i64>,
) -> Result<(Vec<crate::music_publish::PublishTrack>, Vec<String>), String> {
    use crate::music_publish::PublishTrack;

    let tracks: Vec<Track> = if let Some(cid) = collection_id {
        state.db.get_tracks_for_collection(cid).map_err(|e| e.to_string())?
    } else if let Some(ids) = track_ids {
        ids.iter().filter_map(|id| state.db.get_track_by_id(*id).ok()).collect()
    } else {
        return Err("No tracks specified to publish".to_string());
    };

    if tracks.is_empty() {
        return Err("No tracks to publish".to_string());
    }

    let mut remote_skipped: Vec<String> = Vec::new();
    let publish_tracks: Vec<PublishTrack> = tracks
        .iter()
        .filter_map(|t| match t.filesystem_path() {
            Some(p) if !t.is_remote() => Some(PublishTrack {
                title: t.title.clone(),
                artist: t.artist_name.clone(),
                album: t.album_title.clone(),
                duration_secs: t.duration_secs,
                track_number: t.track_number,
                format: t.format.clone(),
                src_path: p.to_string(),
                tags: state
                    .db
                    .get_tags_for_track(t.id)
                    .map(|tags| tags.into_iter().map(|tag| tag.name).collect())
                    .unwrap_or_default(),
            }),
            _ => {
                remote_skipped.push(t.title.clone());
                None
            }
        })
        .collect();

    if publish_tracks.is_empty() {
        return Err("None of the selected tracks are local files that can be published".to_string());
    }

    Ok((publish_tracks, remote_skipped))
}

/// Generate a self-contained, hostable music-source bundle (index.html +
/// manifest.json + tracks/) from a whole local collection or an explicit set of
/// track ids. Only local files can be bundled; remote/missing tracks are skipped
/// and reported in the result.
#[tauri::command]
pub fn export_music_source(
    state: State<'_, AppState>,
    dest_dir: String,
    name: String,
    base_url: String,
    track_ids: Option<Vec<i64>>,
    collection_id: Option<i64>,
) -> Result<crate::music_publish::ExportResult, String> {
    let (publish_tracks, remote_skipped) = resolve_publish_tracks(&state, track_ids, collection_id)?;

    let mut result = crate::music_publish::export_music_source(&dest_dir, &name, &base_url, &publish_tracks)?;
    result.skipped.extend(remote_skipped);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Regression pin for the extraction of `resolve_publish_tracks` out of
    /// `export_music_source`: for a seeded DB with one local and one remote
    /// track, the helper must return exactly what the old inline logic did —
    /// the local track fully resolved (path, metadata, tags) and the remote
    /// track's title in `skipped`.
    #[test]
    fn test_resolve_publish_tracks_matches_old_inline_logic() {
        let state = test_app_state();

        // Local collection + track (with a tag).
        let local_cid = state
            .db
            .add_collection("local", "Local", Some("/music"), None, None, None, None, None)
            .unwrap()
            .id;
        let artist_id = state.db.get_or_create_artist("Bloc Party").unwrap();
        let album_id = state.db.get_or_create_album("Silent Alarm", Some(artist_id), Some(2005)).unwrap();
        let local_id = state
            .db
            .upsert_track(
                "bloc-party/positive-tension.m4a", "Positive Tension", Some(artist_id), Some(album_id),
                Some(2), Some(235.9), Some("m4a"), Some(9_000_000), None, Some(local_cid), None,
            )
            .unwrap();
        let tag_id = state.db.get_or_create_tag("rock").unwrap();
        state.db.add_track_tag(local_id, tag_id).unwrap();

        // Remote (subsonic) collection + track — must land in `skipped`.
        let remote_cid = state
            .db
            .add_collection("subsonic", "Server", None, Some("https://music.example.com"), Some("u"), None, None, None)
            .unwrap()
            .id;
        let remote_id = state
            .db
            .upsert_track(
                "remote-id-1", "Remote Song", Some(artist_id), None,
                None, Some(200.0), Some("flac"), None, None, Some(remote_cid), None,
            )
            .unwrap();

        let (publish_tracks, skipped) =
            resolve_publish_tracks(&state, Some(vec![local_id, remote_id]), None).unwrap();

        // Exactly the old inline output: one resolved local PublishTrack…
        assert_eq!(publish_tracks.len(), 1);
        let pt = &publish_tracks[0];
        assert_eq!(pt.title, "Positive Tension");
        assert_eq!(pt.artist.as_deref(), Some("Bloc Party"));
        assert_eq!(pt.album.as_deref(), Some("Silent Alarm"));
        assert_eq!(pt.duration_secs, Some(235.9));
        assert_eq!(pt.track_number, Some(2));
        assert_eq!(pt.format.as_deref(), Some("m4a"));
        assert_eq!(pt.src_path, "/music/bloc-party/positive-tension.m4a");
        assert_eq!(pt.tags, vec!["rock".to_string()]);

        // …and the remote track skipped by title.
        assert_eq!(skipped, vec!["Remote Song".to_string()]);

        // The collection_id path resolves the same local track.
        let (by_collection, by_collection_skipped) =
            resolve_publish_tracks(&state, None, Some(local_cid)).unwrap();
        assert_eq!(by_collection.len(), 1);
        assert_eq!(by_collection[0].src_path, pt.src_path);
        assert!(by_collection_skipped.is_empty());
    }

    #[test]
    fn test_resolve_publish_tracks_error_cases() {
        let state = test_app_state();

        // Neither selector given.
        assert!(resolve_publish_tracks(&state, None, None)
            .unwrap_err()
            .contains("No tracks specified"));

        // Selector given but nothing resolves.
        assert!(resolve_publish_tracks(&state, Some(vec![99999]), None)
            .unwrap_err()
            .contains("No tracks to publish"));

        // Only remote tracks -> nothing publishable.
        let remote_cid = state
            .db
            .add_collection("subsonic", "Server", None, Some("https://music.example.com"), Some("u"), None, None, None)
            .unwrap()
            .id;
        let remote_id = state
            .db
            .upsert_track("rid-1", "Remote Only", None, None, None, None, None, None, None, Some(remote_cid), None)
            .unwrap();
        assert!(resolve_publish_tracks(&state, Some(vec![remote_id]), None)
            .unwrap_err()
            .contains("local files"));
    }
}

#[cfg(test)]
mod connect_drive_tests {
    use super::*;

    fn local(path: &str, share: Option<&str>) -> Collection {
        Collection {
            id: 1,
            kind: "local".into(),
            name: "c".into(),
            path: Some(path.into()),
            url: None,
            username: None,
            last_synced_at: None,
            auto_update: false,
            auto_update_interval_mins: 60,
            enabled: true,
            last_sync_duration_secs: None,
            last_sync_error: None,
            server_flavor: None,
            is_network: false,
            mount_source: share.map(Into::into),
        }
    }

    #[test]
    fn test_a_file_finds_the_share_of_the_collection_it_is_in() {
        let cols = vec![
            local("/Volumes/other", Some("smb://nas/other")),
            local("/Volumes/other/Videos", Some("smb://nas/other-videos")),
            local("/Volumes/plain", None),
        ];
        assert_eq!(
            collection_with_share(&cols, "/Volumes/other/Videos/a.mp4"),
            Some(("/Volumes/other/Videos".into(), "smb://nas/other-videos".into()))
        );
        assert_eq!(
            collection_with_share(&cols, "/Volumes/other/Music"),
            Some(("/Volumes/other".into(), "smb://nas/other".into()))
        );
        assert_eq!(collection_with_share(&cols, "/Volumes/plain/a.mp4"), None);
        assert_eq!(collection_with_share(&cols, "/Volumes/other-1/a.mp4"), None);
    }
}
