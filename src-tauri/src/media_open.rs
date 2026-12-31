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
//! takeover nobody asked for). On macOS a group's extensions count only when the
//! bundle gives it no `LSItemContentTypes`, and Tauri adds that list as soon as
//! it knows a type for *one* of them: so the extensions it knows and the ones it
//! doesn't live in separate groups, and `.mkv` (which it takes for an mp4) names
//! its own type, declared in `Info.plist`. Both extension lists are pinned to
//! `scanner::AUDIO_EXTENSIONS` / `VIDEO_EXTENSIONS` by the tests below, and the
//! radio station files (`.pls` / `.m3u`) to
//! `station_file::STATION_FILE_EXTENSIONS`; those have a stash of their own.

use std::path::{Path, PathBuf};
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

/// Nudge to call `take_pending_station_files`.
pub const STATION_FILES_OPENED_EVENT: &str = "station-files-opened";

/// `.pls` / `.m3u` files the OS asked us to open, apart from the media ones:
/// those replace the queue, a station keeps it (`station_file.rs`). Same
/// pull-once stash, one path per file.
#[derive(Default)]
pub struct PendingStationFiles(pub Mutex<Vec<String>>);

impl PendingStationFiles {
    pub fn stash(&self, paths: Vec<String>) {
        if let Ok(mut pending) = self.0.lock() {
            pending.extend(paths);
        }
    }

    pub fn take(&self) -> Vec<String> {
        self.0.lock().map(|mut p| std::mem::take(&mut *p)).unwrap_or_default()
    }
}

#[tauri::command]
pub fn take_pending_station_files(pending: tauri::State<'_, PendingStationFiles>) -> Vec<String> {
    pending.take()
}

/// The media file paths in a launch argv, made absolute against `cwd` (the
/// directory the launch came from). Windows associations launch
/// `viboplr.exe "<path>"`, so each path is a plain argument. `argv[0]` (the
/// executable) and flags are skipped; a `.mixtape` is not media (it has its own
/// path, `mixtape::mixtape_path_from_argv`).
pub fn media_paths_from_argv(argv: &[String], cwd: Option<&Path>) -> Vec<String> {
    paths_from_argv(argv, cwd, crate::scanner::is_media_file)
}

/// The `.pls` / `.m3u` paths in a launch argv, resolved the same way.
pub fn station_files_from_argv(argv: &[String], cwd: Option<&Path>) -> Vec<String> {
    paths_from_argv(argv, cwd, crate::station_file::is_station_file)
}

/// An address is not a file, whatever it ends in: a deep link arrives in the
/// same argv (`viboplr://station?url=…/live.mp3`).
fn paths_from_argv(argv: &[String], cwd: Option<&Path>, wanted: impl Fn(&Path) -> bool) -> Vec<String> {
    argv.iter()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .filter(|a| !a.contains("://"))
        .filter(|a| wanted(Path::new(a)))
        .map(|a| absolute_from(a, cwd))
        .collect()
}

/// `arg` as an absolute path: a relative one is joined onto `cwd`. A second
/// instance forwards its argv to the running one, which resolves paths later
/// in its own process — `song.mp3` typed in `D:\Music` must not be looked up
/// in whatever folder the first launch started in. With no `cwd` (or an empty
/// one) the argument is returned as given.
pub fn absolute_from(arg: &str, cwd: Option<&Path>) -> String {
    let path = Path::new(arg);
    match cwd {
        Some(dir) if !path.is_absolute() && !dir.as_os_str().is_empty() => {
            PathBuf::from(dir).join(path).to_string_lossy().into_owned()
        }
        _ => arg.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scanner::{AUDIO_EXTENSIONS, VIDEO_EXTENSIONS};
    use crate::station_file::STATION_FILE_EXTENSIONS;

    fn argv(args: &[&str]) -> Vec<String> {
        args.iter().map(|s| s.to_string()).collect()
    }

    /// An absolute path on the platform running the test.
    #[cfg(windows)]
    const ABS_DIR: &str = "D:\\Music";
    #[cfg(not(windows))]
    const ABS_DIR: &str = "/Music";

    fn abs(name: &str) -> String {
        Path::new(ABS_DIR).join(name).to_string_lossy().into_owned()
    }

    #[test]
    fn media_paths_from_argv_takes_every_media_argument() {
        let (song, clip) = (abs("01 Song.MP3"), abs("clip.mkv"));
        assert_eq!(
            media_paths_from_argv(&argv(&["viboplr.exe", &song, &clip]), None),
            vec![song.clone(), clip.clone()]
        );
        // Already absolute: the cwd is not applied.
        assert_eq!(media_paths_from_argv(&argv(&["viboplr.exe", &song]), Some(Path::new("/elsewhere"))), vec![song]);
    }

    #[test]
    fn media_paths_from_argv_resolves_relative_paths_against_the_callers_cwd() {
        let cwd = Path::new(ABS_DIR);
        assert_eq!(
            media_paths_from_argv(&argv(&["viboplr", "song.mp3", "sub/clip.mkv"]), Some(cwd)),
            vec![abs("song.mp3"), cwd.join("sub/clip.mkv").to_string_lossy().into_owned()]
        );
        // An empty cwd (nothing to resolve against) leaves the argument alone.
        assert_eq!(media_paths_from_argv(&argv(&["viboplr", "song.mp3"]), Some(Path::new(""))), vec!["song.mp3".to_string()]);
    }

    #[test]
    fn media_paths_from_argv_ignores_everything_else() {
        let none = |args: &[&str]| media_paths_from_argv(&argv(args), None).is_empty();
        assert!(none(&["song.mp3"])); // argv[0]
        assert!(none(&["viboplr", "--profile", "work"]));
        assert!(none(&["viboplr", "/m/road.mixtape"]));
        assert!(none(&["viboplr", "viboplr://play?title=x"]));
        assert!(none(&["viboplr", "notes.txt"]));
    }

    #[test]
    fn station_files_are_taken_apart_from_media() {
        let (pls, song) = (abs("listen.PLS"), abs("song.mp3"));
        let args = argv(&["viboplr", &pls, &song, "radio.m3u", "list.m3u8", "https://a.example/listen.pls", "viboplr://station?url=http://a/b.m3u", "viboplr://station?url=https%3A%2F%2Fa%2Flive.mp3"]);
        assert_eq!(station_files_from_argv(&args, Some(Path::new(ABS_DIR))), vec![pls, abs("radio.m3u")]);
        assert_eq!(media_paths_from_argv(&args, None), vec![song]);

        let p = PendingStationFiles::default();
        p.stash(vec!["/a.pls".into()]);
        p.stash(vec!["/b.m3u".into()]);
        assert_eq!(p.take(), vec!["/a.pls".to_string(), "/b.m3u".into()]);
        assert!(p.take().is_empty());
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
        // A kind is its own group plus any `<name>.<something>` one.
        let exts_of = |name: &str| -> Vec<String> {
            let mut v: Vec<String> = Vec::new();
            for entry in assoc {
                let group = entry["name"].as_str().unwrap_or_default();
                if group != name && !group.starts_with(&format!("{name}.")) {
                    continue;
                }
                assert_eq!(entry["rank"], "Alternate", "{group} must not claim to be the default");
                assert_eq!(entry["role"], "Viewer");
                v.extend(entry["ext"].as_array().unwrap().iter().map(|e| e.as_str().unwrap().to_string()));
            }
            v.sort();
            v
        };
        assert_eq!(exts_of("Viboplr.Audio"), sorted(AUDIO_EXTENSIONS));
        assert_eq!(exts_of("Viboplr.Video"), sorted(VIDEO_EXTENSIONS));
        assert_eq!(exts_of("Viboplr.Station"), sorted(STATION_FILE_EXTENSIONS));
        // The macOS file replaces the base list wholesale (JSON merge patch),
        // so it must carry the mixtape association too.
        assert!(assoc.iter().any(|a| a["ext"].as_array().unwrap().iter().any(|e| e == "mixtape")));
    }

    /// macOS ignores a group's extensions once the bundle gives it content
    /// types, and Tauri does that when it knows a type for any one of them
    /// (`extension_to_uti` in tauri-utils). Mixing the two kinds left `.mkv`,
    /// `.flac` and most others registered on paper only.
    #[test]
    fn macos_association_groups_do_not_hide_extensions() {
        // Tauri's audio/video table. `mkv` is in it too, wrongly, as an mp4.
        const TYPED_BY_TAURI: &[&str] = &["mp3", "wav", "aac", "m4a", "mp4", "mov", "avi"];
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        let mut saw_mkv = false;
        for entry in conf["bundle"]["fileAssociations"].as_array().unwrap() {
            let exts: Vec<&str> = entry["ext"].as_array().unwrap().iter().map(|e| e.as_str().unwrap()).collect();
            if exts.contains(&"mkv") {
                saw_mkv = true;
                assert_eq!(exts, ["mkv"], "mkv needs a group of its own");
                assert_eq!(entry["contentTypes"], serde_json::json!(["org.matroska.mkv"]));
                assert!(include_str!("../Info.plist").contains("<string>org.matroska.mkv</string>"));
                continue;
            }
            let typed = exts.iter().filter(|e| TYPED_BY_TAURI.contains(e)).count();
            assert!(typed == 0 || typed == exts.len(), "{exts:?} mixes extensions Tauri has a type for with ones it hasn't");
            assert!(entry["contentTypes"].is_null(), "{exts:?}: content types would hide the extensions");
        }
        assert!(saw_mkv);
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
        assert_eq!(exts_of("Viboplr.Station"), sorted(STATION_FILE_EXTENSIONS));
        // Install and uninstall must list the same extensions.
        let removed: Vec<&str> = nsh.lines().filter(|l| l.trim().starts_with("!insertmacro VIBO_REMOVE_OPEN_WITH")).collect();
        assert_eq!(removed.len(), AUDIO_EXTENSIONS.len() + VIDEO_EXTENSIONS.len() + STATION_FILE_EXTENSIONS.len());
    }
}
