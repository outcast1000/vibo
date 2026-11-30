//! What Subsonic/Navidrome and Jellyfin answer about a song beyond the stream:
//! its lyrics and its artist's picture, read into one shape for both. Pure —
//! the requests live in `subsonic.rs` / `jellyfin.rs`, the commands in
//! `commands/servers.rs` — so the parsing is tested without a server.

use serde::Serialize;
use serde_json::Value;

/// A song's lyrics as the server has them: LRC text when it timed them.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ServerLyrics {
    pub text: String,
    /// "synced" (LRC) or "plain" — the same words `local_lyrics` uses.
    pub kind: &'static str,
    /// "Navidrome" style label for the attribution line: the server kind.
    pub server: &'static str,
}

/// One playback event a player reports to the server it plays from
/// (`report_server_playback`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlayEvent {
    Started,
    Progress,
    Stopped,
    /// The play counted (the scrobble threshold): mark it played.
    Played,
}

impl PlayEvent {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "started" => Some(Self::Started),
            "progress" => Some(Self::Progress),
            "stopped" => Some(Self::Stopped),
            "played" => Some(Self::Played),
            _ => None,
        }
    }
}

/// `[mm:ss.xx]` for a time in seconds.
fn lrc_stamp(secs: f64) -> String {
    let centis = (secs.max(0.0) * 100.0).round() as u64;
    format!("[{:02}:{:02}.{:02}]", centis / 6000, (centis / 100) % 60, centis % 100)
}

/// Lines (each with its start, when timed) as lyrics text: LRC when every
/// line has a start, else the words alone. `None` when there are no words.
pub(crate) fn lyrics_from_lines(lines: &[(Option<f64>, String)], server: &'static str) -> Option<ServerLyrics> {
    if lines.iter().all(|(_, text)| text.trim().is_empty()) {
        return None;
    }
    let synced = lines.iter().all(|(start, _)| start.is_some());
    let text = if synced {
        lines
            .iter()
            .map(|(start, line)| format!("{}{}", lrc_stamp(start.unwrap_or(0.0)), line))
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        lines.iter().map(|(_, line)| line.as_str()).collect::<Vec<_>>().join("\n")
    };
    Some(ServerLyrics { text, kind: if synced { "synced" } else { "plain" }, server })
}

/// OpenSubsonic `getLyricsBySongId` (`lyricsList.structuredLyrics`): the
/// first synced entry, else the first one. `start` is milliseconds.
pub(crate) fn parse_subsonic_lyrics(response: &Value) -> Option<ServerLyrics> {
    let entries = response["lyricsList"]["structuredLyrics"].as_array()?;
    let pick = entries
        .iter()
        .find(|e| e["synced"].as_bool() == Some(true))
        .or_else(|| entries.first())?;
    let synced = pick["synced"].as_bool() == Some(true);
    let offset_ms = pick["offset"].as_f64().unwrap_or(0.0);
    let lines: Vec<(Option<f64>, String)> = pick["line"]
        .as_array()?
        .iter()
        .map(|l| {
            let start = if synced { l["start"].as_f64().map(|ms| ((ms + offset_ms) / 1000.0).max(0.0)) } else { None };
            (start, l["value"].as_str().unwrap_or("").to_string())
        })
        .collect();
    lyrics_from_lines(&lines, "Subsonic")
}

/// Jellyfin `/Audio/{id}/Lyrics` (10.9+): `Lyrics[].Text`, with `Start` in
/// ticks (10,000,000 a second) when the lyrics are timed.
pub(crate) fn parse_jellyfin_lyrics(response: &Value) -> Option<ServerLyrics> {
    let lines: Vec<(Option<f64>, String)> = response["Lyrics"]
        .as_array()?
        .iter()
        .map(|l| {
            let start = l["Start"].as_f64().map(|t| t / 10_000_000.0);
            (start, l["Text"].as_str().unwrap_or("").to_string())
        })
        .collect();
    lyrics_from_lines(&lines, "Jellyfin")
}

/// A name folded for comparison: case and accents ignored, like the
/// library's own matching (`find_track_by_metadata`).
pub(crate) fn fold_name(name: &str) -> String {
    crate::db::strip_diacritics(&name.trim().to_lowercase())
}

/// The id of the artist called `artist_name` among a song's credits (each
/// `(id, name)` pair in credit order). By name only: the library's names came
/// from this server, and a song credited to someone else — a legacy Subsonic
/// song names only its performer, never its album artist — must not lend
/// that artist's picture to the one asked for.
pub(crate) fn credited_artist_id(credits: &[(String, String)], artist_name: &str) -> Option<String> {
    let want = fold_name(artist_name);
    credits.iter().find(|(_, name)| fold_name(name) == want).map(|(id, _)| id.clone())
}

/// A Subsonic song's artist credits (`artists`, then `albumArtists` —
/// OpenSubsonic — then the legacy `artistId` + `artist` pair), de-duplicated.
pub(crate) fn subsonic_song_credits(song: &Value) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut push = |id: Option<&str>, name: Option<&str>| {
        if let (Some(id), Some(name)) = (id.filter(|s| !s.is_empty()), name.filter(|s| !s.is_empty())) {
            if !out.iter().any(|(i, _)| i == id) {
                out.push((id.to_string(), name.to_string()));
            }
        }
    };
    for key in ["artists", "albumArtists"] {
        for a in song[key].as_array().into_iter().flatten() {
            push(a["id"].as_str(), a["name"].as_str());
        }
    }
    push(song["artistId"].as_str(), song["artist"].as_str());
    out
}

/// A Jellyfin item's artist credits (`ArtistItems`, then `AlbumArtists`).
pub(crate) fn jellyfin_item_credits(item: &Value) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for key in ["ArtistItems", "AlbumArtists"] {
        for a in item[key].as_array().into_iter().flatten() {
            if let (Some(id), Some(name)) = (a["Id"].as_str(), a["Name"].as_str()) {
                if !id.is_empty() && !out.iter().any(|(i, _)| i == id) {
                    out.push((id.to_string(), name.to_string()));
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_subsonic_lyrics_prefer_the_synced_entry_and_apply_its_offset() {
        let r = json!({ "lyricsList": { "structuredLyrics": [
            { "synced": false, "line": [{ "value": "plain words" }] },
            { "synced": true, "offset": -500, "line": [
                { "start": 1500, "value": "First" }, { "start": 65_250, "value": "Second" } ] }
        ] } });
        let l = parse_subsonic_lyrics(&r).unwrap();
        assert_eq!(l.kind, "synced");
        assert_eq!(l.text, "[00:01.00]First\n[01:04.75]Second");
    }

    #[test]
    fn test_subsonic_plain_lyrics_and_none() {
        let r = json!({ "lyricsList": { "structuredLyrics": [
            { "synced": false, "line": [{ "value": "a" }, { "value": "b" }] } ] } });
        assert_eq!(parse_subsonic_lyrics(&r).unwrap(), ServerLyrics { text: "a\nb".into(), kind: "plain", server: "Subsonic" });
        assert_eq!(parse_subsonic_lyrics(&json!({ "lyricsList": {} })), None);
        assert_eq!(parse_subsonic_lyrics(&json!({ "lyricsList": { "structuredLyrics": [] } })), None);
        let blank = json!({ "lyricsList": { "structuredLyrics": [{ "line": [{ "value": " " }] }] } });
        assert_eq!(parse_subsonic_lyrics(&blank), None);
    }

    #[test]
    fn test_jellyfin_lyrics_are_synced_only_when_every_line_is_timed() {
        let timed = json!({ "Lyrics": [{ "Text": "One", "Start": 12_340_000_0u64 }, { "Text": "Two", "Start": 0 }] });
        let l = parse_jellyfin_lyrics(&timed).unwrap();
        assert_eq!(l.kind, "synced");
        assert_eq!(l.text, "[00:12.34]One\n[00:00.00]Two");
        let mixed = json!({ "Lyrics": [{ "Text": "One", "Start": 10_000_000 }, { "Text": "Two" }] });
        assert_eq!(parse_jellyfin_lyrics(&mixed).unwrap().text, "One\nTwo");
        assert_eq!(parse_jellyfin_lyrics(&json!({})), None);
    }

    #[test]
    fn test_the_artist_is_found_among_the_credits_by_folded_name() {
        let credits = vec![("1".to_string(), "Björk".to_string()), ("2".to_string(), "Thom Yorke".to_string())];
        assert_eq!(credited_artist_id(&credits, "bjork"), Some("1".into()));
        assert_eq!(credited_artist_id(&credits, "THOM YORKE "), Some("2".into()));
        assert_eq!(credited_artist_id(&credits, "Someone Else"), None);
        // A song credited to one other artist doesn't stand for the one asked.
        let one = vec![("9".to_string(), "Mono".to_string())];
        assert_eq!(credited_artist_id(&one, "Various Artists"), None);
    }

    #[test]
    fn test_song_credits_read_both_servers() {
        let song = json!({ "artistId": "a1", "artist": "Mono", "artists": [{ "id": "a1", "name": "Mono" }, { "id": "a2", "name": "World's End Girlfriend" }] });
        assert_eq!(subsonic_song_credits(&song).len(), 2);
        let legacy = json!({ "artistId": "a1", "artist": "Mono" });
        assert_eq!(subsonic_song_credits(&legacy), vec![("a1".to_string(), "Mono".to_string())]);
        let item = json!({ "ArtistItems": [{ "Id": "j1", "Name": "Mono" }], "AlbumArtists": [{ "Id": "j1", "Name": "Mono" }, { "Id": "j2", "Name": "Various Artists" }] });
        assert_eq!(jellyfin_item_credits(&item).len(), 2);
    }
}
