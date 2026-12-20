//! Audio and video files the OS asked us to open: Finder's "Open With",
//! Explorer's "Open with", a double-click once the user has picked Vibo as the
//! default, `open -a Viboplr song.mp3`.
//!
//! Same shape as `mixtape::PendingMixtapeOpen`: the backend stash is the single
//! consumption point (pull-once) and the `media-files-opened` event only a
//! nudge, because a cold launch delivers the paths before the webview has
//! subscribed — an event alone is simply lost. The frontend pulls once the
//! restored queue is applied (or the restore would replace what was opened) and
//! **replaces the queue** with the files (owner decision, 2026-12-20).
//!
//! The registration that makes the OS offer Vibo lives in the bundle config:
//! `tauri.macos.conf.json` (`fileAssociations`, rank Alternate) and
//! `windows/media-associations.nsh` (an installer hook — Tauri's own Windows
//! association would overwrite each extension's default handler, which is a
//! takeover nobody asked for). Both extension lists are pinned to
//! `scanner::AUDIO_EXTENSIONS` / `VIDEO_EXTENSIONS` by the tests below.

use std::path::Path;
use std::sync::Mutex;

/// Event the frontend listens to; a nudge to call `take_pending_media_open`.
pub const MEDIA_FILES_OPENED_EVENT: &str = "media-files-opened";

/// One entry per OS delivery (a macOS `Opened` event, a second-instance argv,
/// the launch argv). Batches are kept apart because Explorer opens a multi-file
/// selection as one process *per file*, in no particular order: the frontend
/// sorts only when several deliveries were coalesced, and keeps a single
/// delivery's order (Finder's) as it came.
#[derive(Default)]
pub struct PendingMediaOpen(pub Mutex<Vec<Vec<String>>>);

impl PendingMediaOpen {
    pub fn stash(&self, paths: Vec<String>) {
        if paths.is_empty() {
            return;
        }
        // Poison-tolerant: a panic elsewhere must not turn a double-click
        // into a crash of the running app.
        if let Ok(mut pending) = self.0.lock() {
            pending.push(paths);
        }
    }

    pub fn take(&self) -> Vec<Vec<String>> {
        self.0.lock().map(|mut p| std::mem::take(&mut *p)).unwrap_or_default()
    }
}

/// Consume the files the OS asked us to open (see `PendingMediaOpen`).
#[tauri::command]
pub fn take_pending_media_open(pending: tauri::State<'_, PendingMediaOpen>) -> Vec<Vec<String>> {
    pending.take()
}

/// The media file paths in a launch argv. Windows associations launch
/// `viboplr.exe "<path>"`, so each path is a plain argument. `argv[0]` (the
/// executable) and flags are skipped; a `.mixtape` is not media (it has its own
/// path, `mixtape::mixtape_path_from_argv`).
pub fn media_paths_from_argv(argv: &[String]) -> Vec<String> {
    argv.iter()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .filter(|a| crate::scanner::is_media_file(Path::new(a)))
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scanner::{AUDIO_EXTENSIONS, VIDEO_EXTENSIONS};

    fn argv(args: &[&str]) -> Vec<String> {
        args.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn media_paths_from_argv_takes_every_media_argument() {
        assert_eq!(
            media_paths_from_argv(&argv(&["C:\\Vibo\\viboplr.exe", "D:\\Music\\01 Song.MP3", "D:\\v\\clip.mkv"])),
            vec!["D:\\Music\\01 Song.MP3".to_string(), "D:\\v\\clip.mkv".to_string()]
        );
    }

    #[test]
    fn media_paths_from_argv_ignores_everything_else() {
        assert!(media_paths_from_argv(&argv(&["song.mp3"])).is_empty()); // argv[0]
        assert!(media_paths_from_argv(&argv(&["viboplr", "--profile", "work"])).is_empty());
        assert!(media_paths_from_argv(&argv(&["viboplr", "/m/road.mixtape"])).is_empty());
        assert!(media_paths_from_argv(&argv(&["viboplr", "viboplr://play?title=x"])).is_empty());
        assert!(media_paths_from_argv(&argv(&["viboplr", "notes.txt"])).is_empty());
    }

    #[test]
    fn stash_keeps_deliveries_apart_and_take_drains() {
        let p = PendingMediaOpen::default();
        p.stash(vec!["/a.mp3".into(), "/b.mp3".into()]);
        p.stash(vec![]); // nothing to open is not a delivery
        p.stash(vec!["/c.mp3".into()]);
        assert_eq!(p.take(), vec![vec!["/a.mp3".to_string(), "/b.mp3".into()], vec!["/c.mp3".into()]]);
        assert!(p.take().is_empty());
    }

    fn sorted(list: &[&str]) -> Vec<String> {
        let mut v: Vec<String> = list.iter().map(|s| s.to_string()).collect();
        v.sort();
        v
    }

    /// The macOS bundle registers exactly the extensions the app plays.
    #[test]
    fn macos_associations_match_the_scanner() {
        let raw = include_str!("../tauri.macos.conf.json");
        let conf: serde_json::Value = serde_json::from_str(raw).unwrap();
        let assoc = conf["bundle"]["fileAssociations"].as_array().unwrap();
        let exts_of = |name: &str| -> Vec<String> {
            let entry = assoc.iter().find(|a| a["name"] == name).unwrap_or_else(|| panic!("no {name} entry"));
            assert_eq!(entry["rank"], "Alternate", "{name} must not claim to be the default");
            assert_eq!(entry["role"], "Viewer");
            let mut v: Vec<String> =
                entry["ext"].as_array().unwrap().iter().map(|e| e.as_str().unwrap().to_string()).collect();
            v.sort();
            v
        };
        assert_eq!(exts_of("Viboplr.Audio"), sorted(AUDIO_EXTENSIONS));
        assert_eq!(exts_of("Viboplr.Video"), sorted(VIDEO_EXTENSIONS));
        // The macOS file replaces the base list wholesale (JSON merge patch),
        // so it must carry the mixtape association too.
        assert!(assoc.iter().any(|a| a["ext"].as_array().unwrap().iter().any(|e| e == "mixtape")));
    }

    /// The Windows installer hook registers exactly the extensions the app plays.
    #[test]
    fn windows_associations_match_the_scanner() {
        let nsh = include_str!("../windows/media-associations.nsh");
        let exts_of = |class: &str| -> Vec<String> {
            let mut v: Vec<String> = nsh
                .lines()
                .filter_map(|l| l.trim().strip_prefix("!insertmacro VIBO_OPEN_WITH \""))
                .filter_map(|rest| {
                    let (ext, rest) = rest.split_once('"')?;
                    (rest.trim() == format!("\"{class}\"")).then(|| ext.to_string())
                })
                .collect();
            v.sort();
            v
        };
        assert_eq!(exts_of("Viboplr.Audio"), sorted(AUDIO_EXTENSIONS));
        assert_eq!(exts_of("Viboplr.Video"), sorted(VIDEO_EXTENSIONS));
        // Install and uninstall must list the same extensions.
        let removed: Vec<&str> = nsh.lines().filter(|l| l.trim().starts_with("!insertmacro VIBO_REMOVE_OPEN_WITH")).collect();
        assert_eq!(removed.len(), AUDIO_EXTENSIONS.len() + VIDEO_EXTENSIONS.len());
    }
}
