// Media-server commands that aren't about a collection's setup: the songs'
// lyrics, and playback reports back to the server a track plays from.
use super::*;
use crate::media_server::{PlayEvent, ServerLyrics};

/// How long one server lyrics lookup may take: the lyrics chain waits on it
/// before asking the web providers.
const SERVER_LYRICS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(8);
/// Server copies of a song asked for its lyrics, at most.
const SERVER_LYRICS_CANDIDATES: usize = 2;

/// A song's lyrics from the media server that holds it — the built-in
/// `core:server-lyrics` provider (OpenSubsonic `getLyricsBySongId`, Jellyfin
/// `/Audio/{id}/Lyrics`). `path` names the copy when it is a server location;
/// otherwise the library's server copies of the song (audio only, by title +
/// artist) are asked, so a local file without lyrics can still get the
/// server's. `None`: no server copy, or no server had lyrics for it.
#[tauri::command]
pub async fn get_server_lyrics(
    state: State<'_, AppState>,
    title: String,
    artist_name: Option<String>,
    path: Option<String>,
) -> Result<Option<ServerLyrics>, String> {
    with_db(&state, move |db| -> Result<_, String> {
        let mut locations: Vec<String> = Vec::new();
        if let Some(p) = path.filter(|p| is_server_location(p)) {
            locations.push(p);
        }
        for t in db
            .find_tracks_by_metadata(&title, artist_name.as_deref(), None)
            .map_err(|e| e.to_string())?
        {
            if locations.len() >= SERVER_LYRICS_CANDIDATES {
                break;
            }
            if is_server_location(&t.path)
                && !crate::jellyfin::is_video_format(t.format.as_deref())
                && !locations.contains(&t.path)
            {
                locations.push(t.path);
            }
        }
        for location in locations {
            match server_lyrics_at(db, &location) {
                Ok(Some(found)) => return Ok(Some(found)),
                Ok(None) => {}
                // One server failing (offline, a legacy server without the
                // lyrics extension) is a miss, not an error for the chain.
                Err(e) => log::info!("Server lyrics lookup failed: {}", e),
            }
        }
        Ok(None)
    })
    .await
}

fn server_lyrics_at(db: &Database, location: &str) -> Result<Option<ServerLyrics>, String> {
    let loc = resolve_server_location_parts(db, location)?;
    match loc.kind {
        ServerKind::Jellyfin => jellyfin_client_for(db, loc.collection_id)?
            .lyrics(&loc.remote_id, SERVER_LYRICS_TIMEOUT)
            .map_err(|e| e.to_string()),
        ServerKind::Subsonic => subsonic_client_for(db, loc.collection_id)?
            .lyrics(&loc.remote_id, SERVER_LYRICS_TIMEOUT)
            .map_err(|e| e.to_string()),
    }
}

/// Report a playback event for the server track at `path` to the server it
/// plays from, with the collection's own sign-in — the plugin API's
/// `api.collections.reportPlayback`, so a plugin never holds the token.
/// `event` is `started` / `progress` / `stopped` / `played`. Jellyfin takes
/// all four (resume points, Continue Watching, played marks); Subsonic only
/// `started` (its "now playing") and `played` (a counted play), and answers
/// `"ignored"` for the rest. Anything but a server location is refused.
#[tauri::command]
pub async fn report_server_playback(
    state: State<'_, AppState>,
    path: String,
    event: String,
    position_secs: Option<f64>,
    paused: Option<bool>,
) -> Result<&'static str, String> {
    let event = PlayEvent::parse(&event).ok_or_else(|| format!("Unknown playback event {:?}", event))?;
    if !is_server_location(&path) {
        return Err("Not a media-server track".into());
    }
    let position = position_secs.filter(|p| p.is_finite()).unwrap_or(0.0);
    with_db(&state, move |db| -> Result<_, String> {
        let loc = resolve_server_location_parts(db, &path)?;
        match loc.kind {
            ServerKind::Jellyfin => {
                jellyfin_client_for(db, loc.collection_id)?
                    .report_playstate(&loc.remote_id, event, position, paused.unwrap_or(false))
                    .map_err(|e| e.to_string())?;
                Ok("sent")
            }
            ServerKind::Subsonic => {
                let submission = match event {
                    PlayEvent::Started => false,
                    PlayEvent::Played => true,
                    PlayEvent::Progress | PlayEvent::Stopped => return Ok("ignored"),
                };
                subsonic_client_for(db, loc.collection_id)?
                    .scrobble(&loc.remote_id, submission)
                    .map_err(|e| e.to_string())?;
                Ok("sent")
            }
        }
    })
    .await
}
