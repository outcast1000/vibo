//! `.pls` and `.m3u` files opened from the file manager ("Open with", a drop):
//! is it a radio station, or a playlist of songs?
//!
//! `.m3u` is both an ordinary playlist and what sits behind a site's "Listen
//! live" button. The rule: a file whose every entry is an `http(s)` address
//! with no track length is a station; anything else opens as a playlist
//! (`load_playlist`). A `.pls` is always read as a station — Vibo has no `.pls`
//! playlists. `.m3u8` is left out of file opening: online it is usually a
//! stream, on disk usually a playlist.
//!
//! This only lists the addresses. Which entries are mirrors of one station,
//! its name and its logo are the station plugin's (`api.playback.onOpenStation`).

use serde::Serialize;
use std::path::Path;

/// What Vibo offers to open besides media (`media_open.rs` pins the bundle
/// registrations to this).
pub const STATION_FILE_EXTENSIONS: &[&str] = &["pls", "m3u"];

/// A station file is a few lines. Bigger is not one.
const MAX_STATION_FILE_BYTES: u64 = 1024 * 1024;
/// Entries handed on; the rest of a longer list is dropped.
const MAX_ENTRIES: usize = 200;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct StationEntry {
    pub url: String,
    pub name: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum StationFile {
    /// Stream addresses in file order. Empty: the file names no stream.
    Stations { entries: Vec<StationEntry> },
    /// An `.m3u` of songs: open it with `load_playlist`.
    Playlist,
}

pub fn is_station_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| STATION_FILE_EXTENSIONS.contains(&e.to_lowercase().as_str()))
}

/// A playlist file's text. These formats name no encoding: UTF-8 (a BOM is
/// dropped, or the first line would read as an entry), else Latin-1.
pub fn decode_text(bytes: &[u8]) -> String {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    }
}

fn is_http(s: &str) -> bool {
    let lower = s.get(..8).unwrap_or(s).to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

fn clean_name(s: &str) -> Option<String> {
    let s = s.trim();
    (!s.is_empty()).then(|| s.to_string())
}

fn parse_pls(text: &str) -> Vec<StationEntry> {
    // Keys carry a number and come in any order: File1=, Title1=, Length1=.
    let mut files: std::collections::BTreeMap<u32, String> = Default::default();
    let mut titles: std::collections::HashMap<u32, String> = Default::default();
    for line in text.lines() {
        let Some((key, value)) = line.split_once('=') else { continue };
        let key = key.trim().to_ascii_lowercase();
        let value = value.trim();
        if let Some(n) = key.strip_prefix("file").and_then(|n| n.parse().ok()) {
            if is_http(value) {
                files.insert(n, value.to_string());
            }
        } else if let Some(n) = key.strip_prefix("title").and_then(|n| n.parse().ok()) {
            titles.insert(n, value.to_string());
        }
    }
    files
        .into_iter()
        .map(|(n, url)| StationEntry { url, name: titles.get(&n).and_then(|t| clean_name(t)) })
        .collect()
}

/// `#EXTINF:<secs> key="a, b",Name` → (has a length, name).
fn parse_extinf(rest: &str) -> (bool, Option<String>) {
    let end = rest.find(|c: char| c == ',' || c.is_whitespace()).unwrap_or(rest.len());
    let has_length = rest[..end].trim().parse::<f64>().is_ok_and(|secs| secs > 0.0);
    // The name follows the first comma outside a quoted attribute.
    let mut quoted = false;
    let comma = rest.char_indices().find(|&(_, c)| {
        if c == '"' {
            quoted = !quoted;
        }
        c == ',' && !quoted
    });
    (has_length, comma.and_then(|(i, _)| clean_name(&rest[i + 1..])))
}

fn parse_m3u(text: &str) -> StationFile {
    let mut entries = Vec::new();
    let mut name = None;
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if let Some(rest) = line.strip_prefix("#EXTINF:") {
            let (has_length, n) = parse_extinf(rest);
            if has_length {
                return StationFile::Playlist;
            }
            name = n;
        } else if line.starts_with('#') {
            continue;
        } else if is_http(line) {
            entries.push(StationEntry { url: line.to_string(), name: name.take() });
        } else {
            return StationFile::Playlist;
        }
    }
    StationFile::Stations { entries }
}

pub fn read(path: &Path) -> Result<StationFile, String> {
    if !is_station_file(path) {
        return Err("Not a .pls or .m3u file".into());
    }
    let is_pls = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("pls"));
    let size = std::fs::metadata(path).map_err(|e| format!("Failed to read the file: {e}"))?.len();
    if size > MAX_STATION_FILE_BYTES {
        return if is_pls { Err("The file is too large to be a station".into()) } else { Ok(StationFile::Playlist) };
    }
    let text = decode_text(&std::fs::read(path).map_err(|e| format!("Failed to read the file: {e}"))?);
    let mut file = if is_pls { StationFile::Stations { entries: parse_pls(&text) } } else { parse_m3u(&text) };
    if let StationFile::Stations { entries } = &mut file {
        entries.truncate(MAX_ENTRIES);
    }
    Ok(file)
}

/// Read a `.pls` / `.m3u` the user opened or dropped.
#[tauri::command]
pub async fn read_station_file(path: String) -> Result<StationFile, String> {
    crate::commands::run_blocking(move || read(Path::new(&path))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stations(list: &[(&str, Option<&str>)]) -> StationFile {
        StationFile::Stations {
            entries: list
                .iter()
                .map(|(u, n)| StationEntry { url: u.to_string(), name: n.map(str::to_string) })
                .collect(),
        }
    }

    #[test]
    fn m3u_of_addresses_without_lengths_is_a_station() {
        assert_eq!(parse_m3u("http://ice.example/live\n"), stations(&[("http://ice.example/live", None)]));
        assert_eq!(
            parse_m3u("#EXTM3U\r\n#EXTINF:-1,Radio One\r\nHTTPS://a.example/1\r\n#EXTINF:0,Radio Two\r\nhttp://b.example/2"),
            stations(&[("HTTPS://a.example/1", Some("Radio One")), ("http://b.example/2", Some("Radio Two"))])
        );
    }

    #[test]
    fn extinf_attributes_are_not_the_name() {
        assert_eq!(
            parse_m3u("#EXTINF:-1 group-title=\"Jazz, Blues\" tvg-id=\"x\",Night, Jazz\nhttp://a.example/1"),
            stations(&[("http://a.example/1", Some("Night, Jazz"))])
        );
    }

    #[test]
    fn m3u_of_songs_is_a_playlist() {
        assert_eq!(parse_m3u("#EXTM3U\n#EXTINF:215,Artist - Song\nhttp://a.example/song.mp3"), StationFile::Playlist);
        assert_eq!(parse_m3u("../Music/song.mp3"), StationFile::Playlist);
        assert_eq!(parse_m3u("C:\\Music\\song.mp3"), StationFile::Playlist);
        assert_eq!(parse_m3u("http://a.example/live\nsong.mp3"), StationFile::Playlist);
        assert_eq!(parse_m3u("subsonic://host/1"), StationFile::Playlist);
    }

    #[test]
    fn a_file_with_no_entries_names_no_station() {
        assert_eq!(parse_m3u("#EXTM3U\n\n"), stations(&[]));
        assert!(parse_pls("[playlist]\nFile1=C:\\song.mp3\nNumberOfEntries=1").is_empty());
    }

    #[test]
    fn pls_pairs_titles_with_files_in_number_order() {
        assert_eq!(
            parse_pls("[playlist]\nFile10=http://c/10\nTitle2=Two\nfile2 = http://b/2\nFile1=http://a/1?x=y\nTitle1=\nLength1=-1"),
            vec![
                StationEntry { url: "http://a/1?x=y".into(), name: None },
                StationEntry { url: "http://b/2".into(), name: Some("Two".into()) },
                StationEntry { url: "http://c/10".into(), name: None },
            ]
        );
    }

    #[test]
    fn text_is_utf8_or_latin1_without_a_bom() {
        assert_eq!(decode_text(b"\xef\xbb\xbf#EXTM3U"), "#EXTM3U");
        assert_eq!(decode_text("Björk".as_bytes()), "Björk");
        assert_eq!(decode_text(b"Bj\xf6rk"), "Björk");
    }

    #[test]
    fn read_refuses_other_files_and_oversized_pls() {
        let dir = tempfile::tempdir().unwrap();
        let other = dir.path().join("secrets.txt");
        std::fs::write(&other, "http://a.example/1").unwrap();
        assert!(read(&other).is_err());
        assert!(!is_station_file(Path::new("/a/list.m3u8")));

        let big = vec![b'#'; MAX_STATION_FILE_BYTES as usize + 1];
        let (pls, m3u) = (dir.path().join("a.PLS"), dir.path().join("a.m3u"));
        std::fs::write(&pls, &big).unwrap();
        std::fs::write(&m3u, &big).unwrap();
        assert!(read(&pls).is_err());
        assert_eq!(read(&m3u), Ok(StationFile::Playlist));
    }
}
