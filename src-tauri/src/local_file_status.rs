//! Why a local file can't be opened: is it gone, or is the drive it lives on
//! not connected? A track on a NAS share or a USB disk that isn't mounted fails
//! in mpv with the same `loading failed` as a deleted file, so without this the
//! user was told the file "may have been moved or deleted" when all that was
//! needed was to mount the share.
//!
//! Only the volume root is looked at — never the rest of the path — so the
//! answer is cheap and never wakes a sleeping disk further than its mount point.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFileStatus {
    pub exists: bool,
    /// The name of the drive / share the file lives on, when that drive is
    /// not connected. `None` when the file exists, or when its drive is there
    /// (the file itself is missing).
    pub unmounted_volume: Option<String>,
    /// Vibo knows the share and can ask macOS to mount it (`connect_drive`).
    /// Filled in by the command, which has the database; `false` here.
    #[serde(default)]
    pub can_connect: bool,
}

/// Where removable and network volumes are mounted on Unix. A volume is the
/// directory one level under one of these (`/Volumes/<name>`, `/mnt/<name>`),
/// or for the media dirs possibly two (`/media/<user>/<name>`).
const UNIX_ANCHORS: &[&str] = &["/Volumes", "/run/media", "/media", "/mnt"];

/// The drive or share `path` lives on, when that drive isn't connected; `None`
/// when it is (or the path isn't on a removable / network volume at all).
///
/// Judged by what is on disk, not by the path's shape alone: the deepest part
/// of the path that exists is found, and the drive counts as gone only when
/// nothing under the mount area exists, or what exists is an empty directory
/// at mount-point level on the same device as its parent (the leftover
/// `/Volumes/<name>` macOS can leave behind). A folder that is simply missing
/// inside a connected drive, or a plain folder in `/mnt` holding music, is not
/// "not connected".
pub fn unmounted_volume(path: &str) -> Option<String> {
    if let Some((root, name)) = windows_root(path) {
        return (!root.exists()).then_some(name);
    }
    unmounted_volume_under(path, UNIX_ANCHORS)
}

fn unmounted_volume_under(path: &str, anchors: &[&str]) -> Option<String> {
    let anchor = anchors
        .iter()
        .find(|a| path.strip_prefix(**a).is_some_and(|rest| rest.starts_with('/')))?;
    let comps: Vec<&str> = path[anchor.len()..].split('/').filter(|c| !c.is_empty()).collect();
    if comps.is_empty() {
        return None;
    }
    let prefix = |depth: usize| -> PathBuf {
        let mut p = PathBuf::from(anchor);
        p.extend(&comps[..depth]);
        p
    };
    let existing = (1..=comps.len()).rev().find(|&d| prefix(d).exists()).unwrap_or(0);
    let media = anchor.ends_with("/media");
    if existing == 0 {
        return Some(comps[0].to_string());
    }
    // Only a directory at mount-point level can be a leftover mount point; an
    // empty folder deeper inside a connected drive is just an empty folder.
    let mount_level = existing == 1 || (media && existing == 2 && !is_mount_point(&prefix(1)));
    if !mount_level || !is_empty_leftover(&prefix(existing)) {
        return None;
    }
    // `/media/<x>/<y>/…` with `/media/<x>` empty: `<x>` is usually the user's
    // folder and `<y>` the drive — unless `<y>` is the file itself.
    let name = if media && existing == 1 && comps.len() > 2 { comps[1] } else { comps[existing - 1] };
    Some(name.to_string())
}

fn windows_root(path: &str) -> Option<(PathBuf, String)> {
    let bytes = path.as_bytes();
    // Drive letter: "E:\..." or "E:/...". C: is the system drive in practice
    // and a missing C: is not something to report as "not connected".
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        let letter = (bytes[0] as char).to_ascii_uppercase();
        if letter == 'C' {
            return None;
        }
        return Some((PathBuf::from(format!("{letter}:\\")), format!("{letter}:")));
    }
    // UNC: \\server\share\...
    if let Some(rest) = path.strip_prefix("\\\\") {
        let mut it = rest.split('\\');
        let server = it.next().filter(|s| !s.is_empty())?;
        let share = it.next().filter(|s| !s.is_empty())?;
        return Some((
            PathBuf::from(format!("\\\\{server}\\{share}\\")),
            format!("\\\\{server}\\{share}"),
        ));
    }
    None
}

/// A directory on a different device than its parent (Unix). Elsewhere, any
/// existing directory.
fn is_mount_point(dir: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(dir) else { return false };
    if !meta.is_dir() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let Some(parent_meta) = dir.parent().and_then(|p| std::fs::metadata(p).ok()) {
            return parent_meta.dev() != meta.dev();
        }
    }
    true
}

/// An empty directory that isn't a mount point: what is left where a volume
/// was mounted.
fn is_empty_leftover(dir: &Path) -> bool {
    if !dir.is_dir() || is_mount_point_strict(dir) {
        return false;
    }
    std::fs::read_dir(dir).map(|mut it| it.next().is_none()).unwrap_or(false)
}

/// `is_mount_point`, but false where the platform can't tell.
fn is_mount_point_strict(dir: &Path) -> bool {
    if cfg!(unix) { is_mount_point(dir) } else { false }
}

pub fn status(path: &str) -> LocalFileStatus {
    if Path::new(path).exists() {
        return LocalFileStatus { exists: true, unmounted_volume: None, can_connect: false };
    }
    LocalFileStatus { exists: false, unmounted_volume: unmounted_volume(path), can_connect: false }
}

/// Why a collection folder can't be scanned right now, or `None` when it can.
///
/// A scan prunes every track it doesn't see, so scanning a folder that isn't
/// there would empty the collection: an unmounted NAS share reads as "every
/// file was deleted". An empty leftover `/Volumes/<name>` directory counts as
/// unreachable too — listing it succeeds and finds nothing, which is the same
/// trap one level down.
pub fn folder_unreachable_reason(folder: &str) -> Option<String> {
    if let Some(name) = unmounted_volume(folder) {
        return Some(not_connected_message(&name));
    }
    match std::fs::read_dir(folder) {
        Ok(_) => None,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Some(format!("The folder {folder} doesn’t exist — it may have been moved or renamed"))
        }
        Err(e) => Some(format!("The folder {folder} can’t be read: {e}")),
    }
}

/// The sentence for a drive or share that isn't connected. The frontend has
/// its own copy for playback failures (`playbackErrors.ts`).
pub fn not_connected_message(volume: &str) -> String {
    format!("The drive “{volume}” isn’t connected — connect it and try again")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fake mount area: `<tmp>/Volumes` (or `media`, `mnt`) stands in for the
    /// system's, so the checks run against real directories.
    fn area(name: &str) -> (tempfile::TempDir, String) {
        let tmp = tempfile::tempdir().unwrap();
        let anchor = tmp.path().join(name);
        std::fs::create_dir(&anchor).unwrap();
        // Mount areas are Unix paths; on Windows the temp dir has backslashes.
        let s = anchor.to_string_lossy().replace('\\', "/");
        (tmp, s)
    }

    fn check(path: &str, anchor: &str) -> Option<String> {
        unmounted_volume_under(path, &[anchor])
    }

    #[test]
    fn test_a_volume_that_is_gone_is_not_connected() {
        let (_t, vol) = area("Volumes");
        assert_eq!(check(&format!("{vol}/other/Videos/a.wmv"), &vol), Some("other".into()));
    }

    #[test]
    fn test_an_empty_leftover_mount_point_is_not_connected() {
        let (_t, vol) = area("Volumes");
        std::fs::create_dir(format!("{vol}/other")).unwrap();
        assert_eq!(check(&format!("{vol}/other/Videos/a.wmv"), &vol), Some("other".into()));
        // The collection folder itself being the leftover counts too.
        assert_eq!(check(&format!("{vol}/other"), &vol), Some("other".into()));
    }

    #[test]
    fn test_a_missing_file_on_a_connected_volume_is_just_missing() {
        let (_t, vol) = area("Volumes");
        std::fs::create_dir_all(format!("{vol}/other/Videos")).unwrap();
        std::fs::write(format!("{vol}/other/Videos/b.wmv"), b"x").unwrap();
        assert_eq!(check(&format!("{vol}/other/Videos/a.wmv"), &vol), None);
        // An empty folder deep inside a connected volume is not a mount point.
        std::fs::create_dir(format!("{vol}/other/Empty")).unwrap();
        assert_eq!(check(&format!("{vol}/other/Empty/a.wmv"), &vol), None);
    }

    #[test]
    fn test_a_plain_folder_with_music_in_mnt_is_connected() {
        let (_t, mnt) = area("mnt");
        std::fs::create_dir(format!("{mnt}/music")).unwrap();
        std::fs::write(format!("{mnt}/music/a.flac"), b"x").unwrap();
        assert_eq!(check(&format!("{mnt}/music"), &mnt), None);
    }

    #[test]
    fn test_media_with_and_without_a_user_folder() {
        let (_t, media) = area("media");
        // /media/<name>/Music on a connected disk (usbmount layout).
        std::fs::create_dir_all(format!("{media}/usb/Music")).unwrap();
        std::fs::write(format!("{media}/usb/Music/a.flac"), b"x").unwrap();
        assert_eq!(check(&format!("{media}/usb/Music"), &media), None);
        // /media/<user>/<drive> with the drive unplugged: the user folder is empty.
        std::fs::create_dir(format!("{media}/alex")).unwrap();
        assert_eq!(check(&format!("{media}/alex/USB DISK/Music"), &media), Some("USB DISK".into()));
    }

    #[test]
    fn test_paths_off_the_mount_areas_are_never_not_connected() {
        assert_eq!(unmounted_volume("/Users/alex/Music/a.flac"), None);
        assert_eq!(unmounted_volume("relative/a.flac"), None);
        assert_eq!(unmounted_volume("C:\\Users\\a.flac"), None);
    }

    #[test]
    fn test_windows_roots() {
        assert_eq!(windows_root("E:\\Music\\a.flac"), Some((PathBuf::from("E:\\"), "E:".into())));
        assert_eq!(
            windows_root("\\\\nas\\music\\a.flac"),
            Some((PathBuf::from("\\\\nas\\music\\"), "\\\\nas\\music".into()))
        );
    }

    #[test]
    fn test_status_and_folder_reason() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("here.flac");
        std::fs::write(&file, b"x").unwrap();
        assert_eq!(status(&file.to_string_lossy()), LocalFileStatus { exists: true, unmounted_volume: None, can_connect: false });
        assert_eq!(
            status(&dir.path().join("gone.flac").to_string_lossy()),
            LocalFileStatus { exists: false, unmounted_volume: None, can_connect: false }
        );
        assert_eq!(folder_unreachable_reason(&dir.path().to_string_lossy()), None);
        assert!(folder_unreachable_reason(&dir.path().join("gone").to_string_lossy())
            .unwrap()
            .contains("doesn’t exist"));
        let reason = folder_unreachable_reason("/Volumes/viboplr-test-not-mounted-volume/Music").unwrap();
        assert!(reason.contains("“viboplr-test-not-mounted-volume” isn’t connected"), "{reason}");
    }
}
