use crate::entity_image::canonical_slug;
use crate::image_provider;
use crate::models::{
    ImageSource, MainPlaylistReadResult, MainPlaylistState, BundleManifest,
};
use std::path::{Path, PathBuf};

const MANIFEST_FILE: &str = "manifest.json";
const STATE_FILE: &str = "state.json";
/// The cover's file names, one per stored kind. Only one exists at a time:
/// an SVG stays an SVG (the asset protocol types a file by its extension, and
/// WebKit draws SVG only when it is served as `image/svg+xml`), everything else
/// is stored as `cover.jpg`. Rust names it; `read` reports which one exists.
const COVER_FILES: [&str; 2] = ["cover.jpg", "cover.svg"];
const THUMBS_DIR: &str = "thumbs";
/// Extensions a stored image can have, as `image_bytes_for_store` names them.
const STORED_EXTS: [&str; 2] = ["jpg", "svg"];

fn folder(profile_dir: &Path) -> PathBuf {
    profile_dir.join("main-playlist")
}

/// The on-disk thumbnail filename for a track key (its file URI). Rust is the
/// single source of this name: the frontend learns it from the
/// `main-playlist-thumb-ready` event, never recomputes it. See set_thumb.
fn thumb_filename(key: &str, ext: &str) -> String {
    format!("{}.{}", canonical_slug(key), ext)
}

fn thumb_file(profile_dir: &Path, key: &str, ext: &str) -> PathBuf {
    folder(profile_dir).join(THUMBS_DIR).join(thumb_filename(key, ext))
}

/// The thumb already on disk for `key`, whichever kind it was stored as.
fn existing_thumb(profile_dir: &Path, key: &str) -> Option<String> {
    STORED_EXTS
        .iter()
        .find(|ext| thumb_file(profile_dir, key, ext).exists())
        .map(|ext| thumb_filename(key, ext))
}

fn cover_path(profile_dir: &Path, name: &str) -> PathBuf {
    folder(profile_dir).join(name)
}

/// The cover file on disk, if any. Normally only one exists, but a delete can
/// fail (Windows refuses one while the webview holds the file open), so when
/// both are there the newer one is the current play's.
fn existing_cover(profile_dir: &Path) -> Option<&'static str> {
    COVER_FILES
        .iter()
        .copied()
        .filter_map(|name| {
            let modified = std::fs::metadata(cover_path(profile_dir, name)).ok()?.modified().ok();
            Some((name, modified))
        })
        .max_by_key(|(_, modified)| *modified)
        .map(|(name, _)| name)
}

fn cover_name_for(ext: &str) -> &'static str {
    if ext == "svg" { "cover.svg" } else { "cover.jpg" }
}


pub fn ensure_dirs(profile_dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(folder(profile_dir).join(THUMBS_DIR))
        .map_err(|e| format!("create main-playlist dir: {}", e))
}

fn atomic_write(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    // Append ".tmp" to the full filename (so `manifest.json.tmp`, not `manifest.tmp`).
    // Path::with_extension replaces the extension, which is not what we want here.
    let mut tmp_os = dest.as_os_str().to_owned();
    tmp_os.push(".tmp");
    let tmp = PathBuf::from(tmp_os);
    std::fs::write(&tmp, bytes).map_err(|e| format!("write tmp: {}", e))?;
    std::fs::rename(&tmp, dest).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("rename tmp: {}", e)
    })
}

pub fn write(
    profile_dir: &Path,
    manifest: Option<&BundleManifest>,
    state: Option<&MainPlaylistState>,
) -> Result<(), String> {
    ensure_dirs(profile_dir)?;
    if let Some(m) = manifest {
        let json = serde_json::to_vec_pretty(m).map_err(|e| format!("serialize manifest: {}", e))?;
        atomic_write(&folder(profile_dir).join(MANIFEST_FILE), &json)?;
    }
    if let Some(s) = state {
        let json = serde_json::to_vec_pretty(s).map_err(|e| format!("serialize state: {}", e))?;
        atomic_write(&folder(profile_dir).join(STATE_FILE), &json)?;
    }
    Ok(())
}

pub fn read(profile_dir: &Path) -> Result<MainPlaylistReadResult, String> {
    let f = folder(profile_dir);
    let mut manifest = read_json::<BundleManifest>(&f.join(MANIFEST_FILE));
    // Rust names the cover: the manifest only says that the queue has one
    // (older builds always wrote `cover.jpg`), so report the file that
    // actually exists — an SVG logo is stored as `cover.svg`.
    if let Some(m) = manifest.as_mut() {
        if m.cover.is_some() {
            if let Some(name) = existing_cover(profile_dir) {
                m.cover = Some(name.to_string());
            }
        }
    }
    let state = read_json::<MainPlaylistState>(&f.join(STATE_FILE));
    // Existence-check cached thumbs inline so the frontend can seed `thumbInfo`
    // synchronously with the restored queue (replaces the old post-restore
    // `touch_thumbs` round-trip). Keys are the track file URIs; Rust stays the
    // sole namer via `canonical_slug` inside `existing_thumbs`.
    let thumbs = manifest
        .as_ref()
        .map(|m| {
            let keys: Vec<String> = m.tracks.iter().filter_map(|t| t.file.clone()).collect();
            existing_thumbs(profile_dir, &keys)
        })
        .unwrap_or_default();
    Ok(MainPlaylistReadResult { manifest, state, thumbs })
}

/// Track URIs of the persisted live queue, exactly as the manifest stores them.
/// Used as an extra liveness source for cache sweeps (see `storyboard::gc`'s call
/// site in lib.rs): queued tracks need not be library rows — an external video's
/// path exists nowhere in the DB — and the queue is precisely what auto-resumes
/// at startup, so its caches are the ones a sweep must not eat. Verbatim strings,
/// no normalization: the cache key is the md5 of the same string the frontend
/// plays, which for a restored queue is this manifest's `file` field.
pub fn track_paths(profile_dir: &Path) -> Vec<String> {
    read_json::<BundleManifest>(&folder(profile_dir).join(MANIFEST_FILE))
        .map(|m| m.tracks.into_iter().filter_map(|t| t.file).collect())
        .unwrap_or_default()
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    match std::fs::read_to_string(path) {
        Ok(s) => match serde_json::from_str::<T>(&s) {
            Ok(v) => Some(v),
            Err(e) => {
                log::warn!("main_playlist: failed to parse {}: {}", path.display(), e);
                None
            }
        },
        Err(_) => None,
    }
}

pub fn clear(profile_dir: &Path) -> Result<(), String> {
    let f = folder(profile_dir);
    if !f.exists() {
        return Ok(());
    }
    for entry in std::fs::read_dir(&f).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let p = entry.path();
        if p.is_dir() {
            std::fs::remove_dir_all(&p).map_err(|e| format!("remove {}: {}", p.display(), e))?;
        } else {
            std::fs::remove_file(&p).map_err(|e| format!("remove {}: {}", p.display(), e))?;
        }
    }
    ensure_dirs(profile_dir)?; // restore thumbs/ subdirectory
    Ok(())
}

pub fn gc(profile_dir: &Path) -> Result<(), String> {
    let f = folder(profile_dir);
    // Remove legacy sidecar file from older versions
    let _ = std::fs::remove_file(f.join("cover.jpg.src"));
    let thumbs = f.join(THUMBS_DIR);
    if !thumbs.exists() {
        return Ok(());
    }

    // Distinguish "no manifest" from "manifest present but unreadable". A
    // missing manifest means the queue was cleared (clear() also removes the
    // manifest file) → any leftover thumbs are genuine orphans, safe to sweep.
    // A manifest that exists but fails to parse (schema drift, truncated write
    // after a crash, hand-edit) must NOT be treated as "zero referenced
    // thumbs": doing so would wipe the entire thumb cache on the next startup.
    // Bail in that case and leave every thumb in place.
    let manifest_path = f.join(MANIFEST_FILE);
    let manifest = match std::fs::read_to_string(&manifest_path) {
        Ok(contents) => match serde_json::from_str::<BundleManifest>(&contents) {
            Ok(m) => Some(m),
            Err(e) => {
                log::warn!(
                    "main_playlist::gc: manifest exists but failed to parse ({}); \
                     skipping thumb GC to avoid deleting live thumbnails",
                    e
                );
                return Ok(());
            }
        },
        // File absent: queue was cleared (clear() removes the manifest). Leave
        // `manifest` as None → empty referenced set → leftover thumbs collected.
        Err(_) => None,
    };

    // Build the referenced set from each track's `file` URI run through the
    // SAME Rust thumb_filename (canonical_slug) that set_thumb uses to name the
    // file on disk — never the manifest's `thumb` string. The frontend no
    // longer writes `thumb` (it is always null for the main playlist), so the
    // only reliable signal is the file URI itself: a thumb is an orphan iff no
    // current track's slug maps to it. Reference every track with a `file`;
    // tracks that never had a thumb simply won't have a matching file on disk
    // for their slug, so referencing them is harmless.
    let mut referenced: std::collections::HashSet<String> = std::collections::HashSet::new();
    if let Some(m) = &manifest {
        for t in &m.tracks {
            if let Some(file) = &t.file {
                for ext in STORED_EXTS {
                    referenced.insert(thumb_filename(file, ext));
                }
            }
        }
    }

    for entry in std::fs::read_dir(&thumbs).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = match entry.file_name().into_string() {
            Ok(n) => n,
            Err(_) => continue,
        };
        if !referenced.contains(&name) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    Ok(())
}

const COVER_MAX_DIM: u32 = 800;
const THUMB_MAX_DIM: u32 = 150;


fn resize_path_to_jpeg(path: &Path, max_dim: u32) -> Result<Vec<u8>, String> {
    // Decode by content, not by extension: `image::open` picks the decoder
    // from the name, and a plugin's `track-….jpg` can hold a WebP (Spotify's
    // CDN serves WebP), which then failed as "Illegal start bytes".
    let bytes = std::fs::read(path).map_err(|e| format!("open image: {}", e))?;
    resize_bytes_to_jpeg(&bytes, max_dim)
}

/// Largest WebP/GIF/SVG stored unconverted (see `image_bytes_for_store`).
const PASSTHROUGH_MAX_BYTES: usize = 512 * 1024;

/// The bytes to store for a cover or thumb, and the extension to name them
/// by: resized to JPEG when the `image` crate can decode it, else a WebP/GIF of
/// modest size as-is under `.jpg` — the webview identifies raster images by
/// content, so a `.jpg` name holding WebP still displays. Same rule as
/// `mixtape::archive_image`; the crate carries no webp/gif decoders, by
/// decision. An SVG (a station logo) is kept as is under `.svg`: WebKit draws
/// SVG only when it is served as `image/svg+xml`, which the asset protocol
/// decides from the extension. Shown only through `<img>`, where an SVG runs
/// no script and loads nothing external.
fn image_bytes_for_store(bytes: Vec<u8>, max_dim: u32) -> Result<(Vec<u8>, &'static str), String> {
    match resize_bytes_to_jpeg(&bytes, max_dim) {
        Ok(out) => Ok((out, "jpg")),
        Err(decode_err) if bytes.len() <= PASSTHROUGH_MAX_BYTES => {
            match crate::commands::sniff_image_ext(&bytes) {
                Some("webp" | "gif") => Ok((bytes, "jpg")),
                _ if crate::commands::sniff_svg(&bytes) => Ok((bytes, "svg")),
                _ => Err(decode_err),
            }
        }
        Err(decode_err) => Err(decode_err),
    }
}

fn source_image_bytes(src: &ImageSource, max_dim: u32) -> Result<(Vec<u8>, &'static str), String> {
    let bytes = match &src.path {
        Some(p) => std::fs::read(p).map_err(|e| format!("open image: {}", e))?,
        None => fetch_source_bytes(src)?,
    };
    image_bytes_for_store(bytes, max_dim)
}

fn resize_bytes_to_jpeg(bytes: &[u8], max_dim: u32) -> Result<Vec<u8>, String> {
    use image::{imageops::FilterType, GenericImageView};
    let img = image::load_from_memory(bytes).map_err(|e| format!("decode image: {}", e))?;
    let (w, h) = img.dimensions();
    let resized = if w > max_dim || h > max_dim {
        let scale = (max_dim as f32) / (w.max(h) as f32);
        img.resize((w as f32 * scale) as u32, (h as f32 * scale) as u32, FilterType::Lanczos3)
    } else { img };
    let rgb = resized.to_rgb8();
    let mut out = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85);
    enc.encode(rgb.as_raw(), rgb.width(), rgb.height(), image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("encode jpeg: {}", e))?;
    Ok(out)
}

fn fetch_source_bytes(src: &ImageSource) -> Result<Vec<u8>, String> {
    if let Some(url) = &src.url {
        let client = image_provider::http_client()?;
        let resp = client.get(url).send().map_err(|e| format!("http get {}: {}", url, e))?;
        if !resp.status().is_success() {
            return Err(format!("http {} from {}", resp.status(), url));
        }
        return resp.bytes().map_err(|e| e.to_string()).map(|b| b.to_vec());
    }
    Err("ImageSource has neither path nor url".into())
}

/// Generation of the newest `set_cover` call, per profile folder. Calls run
/// on their own blocking threads and a URL fetch can take seconds, so an
/// older call may finish after a newer one: it must then neither write its
/// cover over the newer one's nor delete it. Checking the generation and
/// changing the file happen under this one lock.
static COVER_GENERATIONS: std::sync::Mutex<Option<std::collections::HashMap<PathBuf, u64>>> =
    std::sync::Mutex::new(None);

fn next_cover_generation(profile_dir: &Path) -> u64 {
    let mut map = COVER_GENERATIONS.lock().unwrap_or_else(|e| e.into_inner());
    let gen = map.get_or_insert_with(Default::default).entry(profile_dir.to_path_buf()).or_insert(0);
    *gen += 1;
    *gen
}

/// Run `change` only while `generation` is still the newest for this profile;
/// a superseded call changes nothing and reports success (the newer call owns
/// the file).
fn if_current_cover(profile_dir: &Path, generation: u64, change: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let map = COVER_GENERATIONS.lock().unwrap_or_else(|e| e.into_inner());
    let newest = map.as_ref().and_then(|m| m.get(profile_dir)).copied().unwrap_or(0);
    if newest != generation {
        return Ok(());
    }
    change()
}

/// Store the queue's cover as `cover.jpg` or, for an SVG, `cover.svg`, and
/// remove the other one. Answers the file name written (`None` when cleared,
/// superseded, or the source is the cover itself).
pub fn set_cover(profile_dir: &Path, src: Option<&ImageSource>) -> Result<Option<String>, String> {
    let generation = next_cover_generation(profile_dir);
    set_cover_as(profile_dir, src, generation)
}

fn remove_covers(profile_dir: &Path, keep: Option<&str>) {
    for name in COVER_FILES {
        if Some(name) != keep {
            match std::fs::remove_file(cover_path(profile_dir, name)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    log::warn!("main_playlist: couldn't remove old {}: {}", name, e);
                }
                _ => {}
            }
        }
    }
}

fn set_cover_as(profile_dir: &Path, src: Option<&ImageSource>, generation: u64) -> Result<Option<String>, String> {
    ensure_dirs(profile_dir)?;
    let remove_all = || {
        remove_covers(profile_dir, None);
        Ok(())
    };

    let Some(src) = src else {
        if_current_cover(profile_dir, generation, remove_all)?;
        return Ok(None);
    };

    // Skip if source path is a cover file itself (restored context)
    if let Some(p) = &src.path {
        if COVER_FILES.iter().any(|name| Path::new(p) == cover_path(profile_dir, name)) {
            return Ok(None);
        }
    }

    // A cover that can't be fetched or decoded (a dead station logo) must not
    // leave the previous play's cover behind: the manifest still says the
    // queue has one, so a restored queue would show another play's picture.
    match source_image_bytes(src, COVER_MAX_DIM) {
        Ok((bytes, ext)) => {
            let name = cover_name_for(ext);
            let mut written = false;
            if_current_cover(profile_dir, generation, || {
                // A write that fails is a failed save like any other: leave no
                // cover behind, or the previous play's would be restored.
                if let Err(e) = atomic_write(&cover_path(profile_dir, name), &bytes) {
                    remove_covers(profile_dir, None);
                    return Err(e);
                }
                remove_covers(profile_dir, Some(name));
                written = true;
                Ok(())
            })?;
            Ok(written.then(|| name.to_string()))
        }
        Err(e) => {
            if_current_cover(profile_dir, generation, remove_all)?;
            Err(e)
        }
    }
}

/// Ensure a thumbnail exists for `key` and return its on-disk filename
/// (`canonical_slug(key).jpg`, or `.svg` for an SVG source). Returns the name in BOTH the freshly-written
/// and already-exists branches so the caller can always relay it to the
/// frontend via `main-playlist-thumb-ready` — the frontend never computes this
/// name itself.
pub fn set_thumb(profile_dir: &Path, key: &str, src: &ImageSource) -> Result<String, String> {
    ensure_dirs(profile_dir)?;
    if let Some(filename) = existing_thumb(profile_dir, key) {
        return Ok(filename);
    }
    let (bytes, ext) = source_image_bytes(src, THUMB_MAX_DIM)?;
    atomic_write(&thumb_file(profile_dir, key, ext), &bytes)?;
    Ok(thumb_filename(key, ext))
}

/// The video-file counterpart of `set_thumb`: extract ONE frame from a local
/// video and write it as the queue thumb for `key`. For entries that carry no
/// art of their own — a plugin-scheme video (qbt://…) has no `image_url` and no
/// library row, so its queue row otherwise falls to the film-reel icon.
/// Seeks to 25% of the duration so the frame lands past intros and black
/// leaders. Returns `None` (not an error) when ffmpeg is missing — the caller
/// stays quiet, exactly like the storyboard path.
pub fn set_thumb_from_video(profile_dir: &Path, key: &str, video_path: &Path) -> Result<Option<String>, String> {
    ensure_dirs(profile_dir)?;
    if let Some(filename) = existing_thumb(profile_dir, key) {
        return Ok(Some(filename));
    }
    let filename = thumb_filename(key, "jpg");
    let dest = thumb_file(profile_dir, key, "jpg");
    if !crate::video_frames::is_ffmpeg_available() {
        return Ok(None);
    }
    let duration = crate::video_frames::get_video_duration(video_path)?;
    if duration <= 0.0 {
        return Err("Video has zero duration".to_string());
    }
    let ts = format!("{:.2}", duration * 0.25);
    // Extract to a scratch file beside the destination, then push it through the
    // same resize/JPEG path every other thumb takes, so sizing stays uniform.
    let scratch = dest.with_extension("frame.jpg");
    let mut cmd = crate::video_frames::ffmpeg_command();
    cmd.args([
        "-hide_banner",
        "-loglevel", "error",
        "-ss", &ts,
        "-i", &video_path.to_string_lossy(),
        "-frames:v", "1",
        "-an",
        "-y", &scratch.to_string_lossy(),
    ]);
    let out = cmd.output().map_err(|e| format!("Failed to run ffmpeg: {}", e))?;
    if !out.status.success() || !scratch.exists() {
        let _ = std::fs::remove_file(&scratch);
        return Err(format!(
            "ffmpeg could not extract a frame: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let bytes = resize_path_to_jpeg(&scratch, THUMB_MAX_DIM);
    let _ = std::fs::remove_file(&scratch);
    atomic_write(&dest, &bytes?)?;
    Ok(Some(filename))
}

pub fn remove_thumb(profile_dir: &Path, key: &str) -> Result<(), String> {
    for ext in STORED_EXTS {
        let _ = std::fs::remove_file(thumb_file(profile_dir, key, ext));
    }
    Ok(())
}

/// Restore reconciler: for each key (track file URI) whose thumbnail already
/// exists on disk, return `(key, filename)`. The caller emits
/// `main-playlist-thumb-ready` for each so the frontend can populate its
/// `thumbInfo` map after a restart without recomputing any filename. Keys with
/// no thumb on disk are omitted (they fall back to the live entity-image chain).
pub fn existing_thumbs(profile_dir: &Path, keys: &[String]) -> Vec<(String, String)> {
    keys.iter()
        .filter_map(|key| existing_thumb(profile_dir, key).map(|filename| (key.clone(), filename)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::MixtapeType;

    fn tmp() -> tempfile::TempDir {
        tempfile::tempdir().expect("tempdir")
    }

    fn cover_file(profile_dir: &Path) -> PathBuf {
        cover_path(profile_dir, "cover.jpg")
    }

    const SVG_LOGO: &[u8] = b"\xEF\xBB\xBF\n  <?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 10 10\"><rect width=\"10\" height=\"10\"/></svg>";

    fn svg_source(dir: &Path) -> ImageSource {
        let src = dir.join("logo-header.svg");
        std::fs::write(&src, SVG_LOGO).unwrap();
        ImageSource { path: Some(src.to_string_lossy().into()), url: None }
    }

    fn jpg_source(dir: &Path) -> ImageSource {
        let src = dir.join("src.jpg");
        image::ImageBuffer::from_pixel(1u32, 1u32, image::Rgb([255u8, 255u8, 255u8])).save(&src).unwrap();
        ImageSource { path: Some(src.to_string_lossy().into()), url: None }
    }

    #[test]
    fn ensure_dirs_creates_folder_and_thumbs() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        assert!(folder(t.path()).is_dir());
        assert!(folder(t.path()).join(THUMBS_DIR).is_dir());
    }

    fn sample_manifest() -> BundleManifest {
        BundleManifest {
            version: 1,
            title: "Test".into(),
            mixtape_type: MixtapeType::Custom,
            metadata: Default::default(),
            created_at: "2026-05-01T00:00:00Z".into(),
            created_by: None,
            cover: None,
            tracks: vec![],
        }
    }

    fn sample_state() -> MainPlaylistState {
        MainPlaylistState {
            queue_index: 2,
            queue_mode: "repeat-all".into(),
        }
    }

    #[test]
    fn write_then_read_roundtrips_manifest_and_state() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        write(t.path(), Some(&sample_manifest()), Some(&sample_state())).unwrap();
        let r = read(t.path()).unwrap();
        assert_eq!(r.manifest.unwrap().title, "Test");
        let s = r.state.unwrap();
        assert_eq!(s.queue_index, 2);
        assert_eq!(s.queue_mode, "repeat-all");
    }

    #[test]
    fn track_paths_returns_manifest_uris_verbatim() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        let mut m = sample_manifest();
        m.tracks = vec![
            crate::models::BundleTrack {
                title: "A".into(),
                artist: "".into(),
                album_artist: None,
                album: None,
                duration_secs: None,
                // Verbatim matters: this mixed-slash UNC form is what a restored
                // queue actually plays, and the storyboard cache key is its md5.
                file: Some(r"file://\\NAS\video/A.mp4".into()),
                thumb: None,
                format: None,
                image_url: None,
                media_type: None,
                is_live: None,
                page_url: None,
            },
            crate::models::BundleTrack {
                title: "No file".into(),
                artist: "".into(),
                album_artist: None,
                album: None,
                duration_secs: None,
                file: None,
                thumb: None,
                format: None,
                image_url: None,
                media_type: None,
                is_live: None,
                page_url: None,
            },
        ];
        write(t.path(), Some(&m), None).unwrap();
        assert_eq!(track_paths(t.path()), vec![r"file://\\NAS\video/A.mp4".to_string()]);
    }

    #[test]
    fn track_paths_is_empty_without_a_manifest() {
        let t = tmp();
        assert!(track_paths(t.path()).is_empty());
    }

    #[test]
    fn read_missing_folder_returns_nulls() {
        let t = tmp();
        let r = read(t.path()).unwrap();
        assert!(r.manifest.is_none());
        assert!(r.state.is_none());
        assert!(r.thumbs.is_empty());
    }

    #[test]
    fn read_returns_existing_thumbs_for_queued_tracks_only() {
        // read() existence-checks each queued track's thumb and returns
        // (uri, canonical_slug(uri).jpg) only for those present on disk, so the
        // frontend can seed thumbInfo synchronously (no touch_thumbs round-trip).
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        let with_thumb = "spotify://has-thumb";
        let without_thumb = "spotify://no-thumb";
        // Write the on-disk thumb for only the first track, using the Rust name.
        let fname = format!("{}.jpg", canonical_slug(with_thumb));
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join(&fname), b"x").unwrap();
        let mut m = sample_manifest();
        m.tracks.push(referenced_track(with_thumb));
        m.tracks.push(referenced_track(without_thumb));
        write(t.path(), Some(&m), Some(&sample_state())).unwrap();

        let r = read(t.path()).unwrap();
        assert_eq!(r.thumbs, vec![(with_thumb.to_string(), fname)]);
    }

    #[test]
    fn read_corrupt_manifest_returns_null_manifest_but_keeps_state() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        std::fs::write(folder(t.path()).join(MANIFEST_FILE), "{not json").unwrap();
        write(t.path(), None, Some(&sample_state())).unwrap();
        let r = read(t.path()).unwrap();
        assert!(r.manifest.is_none());
        assert!(r.state.is_some());
    }

    #[test]
    fn write_is_atomic_no_tmp_left_behind() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        write(t.path(), Some(&sample_manifest()), Some(&sample_state())).unwrap();
        let tmp_manifest = folder(t.path()).join(format!("{}.tmp", MANIFEST_FILE));
        let tmp_state = folder(t.path()).join(format!("{}.tmp", STATE_FILE));
        assert!(!tmp_manifest.exists());
        assert!(!tmp_state.exists());
    }

    #[test]
    fn clear_removes_files_but_keeps_folder() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        write(t.path(), Some(&sample_manifest()), Some(&sample_state())).unwrap();
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join("a.jpg"), b"x").unwrap();
        clear(t.path()).unwrap();
        assert!(folder(t.path()).is_dir());
        assert!(!folder(t.path()).join(MANIFEST_FILE).exists());
        assert!(!folder(t.path()).join(STATE_FILE).exists());
        assert!(!folder(t.path()).join(THUMBS_DIR).join("a.jpg").exists());
    }

    /// A track whose `file` URI produces `canonical_slug(file).jpg` on disk and
    /// carries a non-null `thumb` so gc() treats it as referenced.
    fn referenced_track(file: &str) -> crate::models::BundleTrack {
        crate::models::BundleTrack {
            title: "t".into(),
            artist: "a".into(),
            album_artist: None,
            album: None,
            duration_secs: None,
            file: Some(file.into()),
            // gc() keys off canonical_slug(file), not this string, but it must
            // be non-null for the track to count as referenced.
            thumb: Some(format!("thumbs/{}.jpg", canonical_slug(file))),
            format: None,
            image_url: None,
            media_type: None,
            is_live: None,
            page_url: None,
        }
    }

    #[test]
    fn gc_removes_orphan_thumbs_not_referenced_by_manifest() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        // The on-disk thumb name must match canonical_slug(file) — the same
        // name set_thumb writes — so gc keeps it.
        let keep = format!("{}.jpg", canonical_slug("spotify://keep"));
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join(&keep), b"x").unwrap();
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join("orphan.jpg"), b"x").unwrap();
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join("legacy.jpg.src"), b"url").unwrap();
        let mut m = sample_manifest();
        m.tracks.push(referenced_track("spotify://keep"));
        write(t.path(), Some(&m), None).unwrap();
        gc(t.path()).unwrap();
        assert!(folder(t.path()).join(THUMBS_DIR).join(&keep).exists());
        assert!(!folder(t.path()).join(THUMBS_DIR).join("orphan.jpg").exists());
        assert!(!folder(t.path()).join(THUMBS_DIR).join("legacy.jpg.src").exists());
    }

    #[test]
    fn gc_keys_referenced_thumbs_by_canonical_slug_of_file_not_manifest_thumb_string() {
        // Regression: gc must derive the kept filename from canonical_slug(file)
        // — the exact name set_thumb wrote — never from the manifest's `thumb`
        // string (a JS-side slug mirror that can diverge for non-ASCII / long
        // URIs). Here the manifest's thumb string is deliberately WRONG; the
        // real on-disk file follows the Rust slug. gc must keep the real file.
        use crate::models::BundleTrack;
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        let uri = "spotify://Björk-track";
        let real = format!("{}.jpg", canonical_slug(uri)); // what set_thumb actually writes
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join(&real), b"x").unwrap();
        let mut m = sample_manifest();
        m.tracks.push(BundleTrack {
            title: "t".into(),
            artist: "a".into(),
            album_artist: None,
            album: None,
            duration_secs: None,
            file: Some(uri.into()),
            thumb: Some("thumbs/this-string-is-intentionally-wrong.jpg".into()),
            format: None,
            image_url: None,
            media_type: None,
            is_live: None,
            page_url: None,
        });
        write(t.path(), Some(&m), None).unwrap();
        gc(t.path()).unwrap();
        assert!(
            folder(t.path()).join(THUMBS_DIR).join(&real).exists(),
            "gc deleted a live thumb because it trusted the manifest thumb string instead of canonical_slug(file)"
        );
    }

    #[test]
    fn gc_references_thumbs_by_file_slug_ignoring_manifest_thumb_field() {
        // The frontend no longer writes the manifest `thumb` field (always null
        // for the main playlist). gc must reference a track's thumb purely by
        // canonical_slug(file), regardless of whether `thumb` is set. A thumb
        // whose slug matches a current track's file is kept even though that
        // track carries thumb: None.
        use crate::models::BundleTrack;
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        let keep = thumb_filename("spotify://keep", "jpg");
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join(&keep), b"x").unwrap();
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join("orphan.jpg"), b"x").unwrap();
        let mut m = sample_manifest();
        m.tracks.push(BundleTrack {
            title: "t".into(),
            artist: "a".into(),
            album_artist: None,
            album: None,
            duration_secs: None,
            file: Some("spotify://keep".into()),
            thumb: None, // gc must NOT consult this; slug(file) is the truth
            format: None,
            image_url: None,
            media_type: None,
            is_live: None,
            page_url: None,
        });
        write(t.path(), Some(&m), None).unwrap();
        gc(t.path()).unwrap();
        assert!(folder(t.path()).join(THUMBS_DIR).join(&keep).exists());
        assert!(!folder(t.path()).join(THUMBS_DIR).join("orphan.jpg").exists());
    }

    #[test]
    fn existing_thumbs_returns_only_present_files_with_rust_filename() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        // Write a thumb for one URI; leave the other absent.
        let present = "spotify://Björk-track";
        let fname = thumb_filename(present, "jpg");
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join(&fname), b"x").unwrap();
        let keys = vec![present.to_string(), "tidal://missing".to_string()];
        let got = existing_thumbs(t.path(), &keys);
        assert_eq!(got, vec![(present.to_string(), fname)]);
    }

    #[test]
    fn gc_keeps_all_thumbs_when_manifest_is_corrupt() {
        // Regression: gc runs fire-and-forget at every startup. If the manifest
        // exists but fails to deserialize (schema drift, crash-truncated write,
        // hand-edit), gc must NOT treat that as "zero referenced thumbs" and
        // wipe the cache. It must bail and leave every thumb in place.
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join("a.jpg"), b"x").unwrap();
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join("b.jpg"), b"x").unwrap();
        // Corrupt manifest (valid file, invalid JSON for BundleManifest).
        std::fs::write(folder(t.path()).join(MANIFEST_FILE), "{not valid json").unwrap();
        gc(t.path()).unwrap();
        assert!(folder(t.path()).join(THUMBS_DIR).join("a.jpg").exists());
        assert!(folder(t.path()).join(THUMBS_DIR).join("b.jpg").exists());
    }

    #[test]
    fn gc_collects_all_thumbs_when_manifest_absent() {
        // No manifest file at all means the queue was cleared (clear() removes
        // the manifest). Any leftover thumbs are genuine orphans → collected.
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join("a.jpg"), b"x").unwrap();
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join("b.jpg"), b"x").unwrap();
        assert!(!folder(t.path()).join(MANIFEST_FILE).exists());
        gc(t.path()).unwrap();
        assert!(!folder(t.path()).join(THUMBS_DIR).join("a.jpg").exists());
        assert!(!folder(t.path()).join(THUMBS_DIR).join("b.jpg").exists());
    }

    #[test]
    fn set_cover_copies_local_file() {
        let t = tmp();
        let src = t.path().join("src.jpg");
        let img = image::ImageBuffer::from_pixel(1u32, 1u32, image::Rgb([255u8, 255u8, 255u8]));
        img.save(&src).unwrap();
        ensure_dirs(t.path()).unwrap();
        set_cover(t.path(), Some(&ImageSource { path: Some(src.to_string_lossy().into()), url: None })).unwrap();
        assert!(cover_file(t.path()).exists());
    }

    #[test]
    fn set_cover_skips_when_source_is_cover_file_itself() {
        let t = tmp();
        let src = t.path().join("src.jpg");
        let img = image::ImageBuffer::from_pixel(1u32, 1u32, image::Rgb([255u8, 255u8, 255u8]));
        img.save(&src).unwrap();
        ensure_dirs(t.path()).unwrap();
        set_cover(t.path(), Some(&ImageSource { path: Some(src.to_string_lossy().into()), url: None })).unwrap();
        let m1 = std::fs::metadata(cover_file(t.path())).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        // Calling with the cover file path itself should be a no-op
        let cover = cover_file(t.path());
        set_cover(t.path(), Some(&ImageSource { path: Some(cover.to_string_lossy().into()), url: None })).unwrap();
        let m2 = std::fs::metadata(cover_file(t.path())).unwrap().modified().unwrap();
        assert_eq!(m1, m2, "cover should not be rewritten when source is cover file itself");
    }

    #[test]
    fn a_cover_that_fails_removes_the_previous_plays_cover() {
        let t = tmp();
        let src = t.path().join("src.jpg");
        let img = image::ImageBuffer::from_pixel(1u32, 1u32, image::Rgb([255u8, 255u8, 255u8]));
        img.save(&src).unwrap();
        ensure_dirs(t.path()).unwrap();
        set_cover(t.path(), Some(&ImageSource { path: Some(src.to_string_lossy().into()), url: None })).unwrap();
        assert!(cover_file(t.path()).exists());
        // The next play's cover can't be read (a dead station logo): the old
        // cover must not stay to be shown under the new play's name.
        let missing = t.path().join("gone.png");
        assert!(set_cover(t.path(), Some(&ImageSource { path: Some(missing.to_string_lossy().into()), url: None })).is_err());
        assert!(!cover_file(t.path()).exists());
    }

    #[test]
    fn a_superseded_cover_call_leaves_the_newer_cover_alone() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        let src = t.path().join("src.jpg");
        image::ImageBuffer::from_pixel(1u32, 1u32, image::Rgb([255u8, 255u8, 255u8])).save(&src).unwrap();
        let ok = ImageSource { path: Some(src.to_string_lossy().into()), url: None };
        let dead = ImageSource { path: Some(t.path().join("gone.png").to_string_lossy().into()), url: None };

        // An older call (a dead station logo still fetching) took its
        // generation, then a newer play wrote its cover.
        let older = next_cover_generation(t.path());
        set_cover(t.path(), Some(&ok)).unwrap();
        let newer = std::fs::read(cover_file(t.path())).unwrap();

        // The older call fails late: the newer cover stays.
        assert!(set_cover_as(t.path(), Some(&dead), older).is_err());
        assert_eq!(std::fs::read(cover_file(t.path())).unwrap(), newer);
        // Nor does a late success, or a late clear, replace it.
        let older = next_cover_generation(t.path()) ;
        set_cover(t.path(), Some(&ok)).unwrap();
        set_cover_as(t.path(), None, older).unwrap();
        assert!(cover_file(t.path()).exists());
    }

    #[test]
    fn set_cover_none_removes_cover() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        std::fs::write(cover_file(t.path()), b"x").unwrap();
        set_cover(t.path(), None).unwrap();
        assert!(!cover_file(t.path()).exists());
    }

    #[test]
    fn set_thumb_writes_keyed_file_and_sidecar() {
        let t = tmp();
        let src = t.path().join("t.jpg");
        image::ImageBuffer::from_pixel(1u32, 1u32, image::Rgb([0u8, 0u8, 0u8])).save(&src).unwrap();
        ensure_dirs(t.path()).unwrap();
        set_thumb(t.path(), "lib:42", &ImageSource { path: Some(src.to_string_lossy().into()), url: None }).unwrap();
        assert!(thumb_file(t.path(), "lib:42", "jpg").exists());
    }

    #[test]
    fn set_thumb_decodes_by_content_not_by_extension() {
        // A PNG saved under a .jpg name used to fail: image::open trusted the name.
        let t = tmp();
        let png = t.path().join("p.png");
        image::ImageBuffer::from_pixel(4u32, 4u32, image::Rgb([200u8, 10u8, 10u8])).save(&png).unwrap();
        let misnamed = t.path().join("track-1.jpg");
        std::fs::rename(&png, &misnamed).unwrap();
        set_thumb(t.path(), "spotify://a", &ImageSource { path: Some(misnamed.to_string_lossy().into()), url: None }).unwrap();
        let out = std::fs::read(thumb_file(t.path(), "spotify://a", "jpg")).unwrap();
        assert!(out.starts_with(&[0xFF, 0xD8, 0xFF]), "re-encoded as JPEG");
    }

    #[test]
    fn set_thumb_keeps_a_webp_it_cannot_decode() {
        // Spotify's CDN serves WebP; the plugin saves it as track-….jpg.
        let t = tmp();
        let mut webp = b"RIFF\x24\x00\x00\x00WEBPVP8 ".to_vec();
        webp.extend_from_slice(&[0u8; 32]);
        let src = t.path().join("track-2.jpg");
        std::fs::write(&src, &webp).unwrap();
        set_thumb(t.path(), "spotify://b", &ImageSource { path: Some(src.to_string_lossy().into()), url: None }).unwrap();
        assert_eq!(std::fs::read(thumb_file(t.path(), "spotify://b", "jpg")).unwrap(), webp);
    }

    #[test]
    fn set_thumb_still_refuses_what_is_no_image() {
        let t = tmp();
        let src = t.path().join("junk.jpg");
        std::fs::write(&src, b"not an image").unwrap();
        assert!(set_thumb(t.path(), "spotify://c", &ImageSource { path: Some(src.to_string_lossy().into()), url: None }).is_err());
        assert!(!thumb_file(t.path(), "spotify://c", "jpg").exists());
    }

    #[test]
    fn set_thumb_skips_when_file_exists() {
        let t = tmp();
        let src = t.path().join("t.jpg");
        image::ImageBuffer::from_pixel(1u32, 1u32, image::Rgb([0u8, 0u8, 0u8])).save(&src).unwrap();
        ensure_dirs(t.path()).unwrap();
        let s = ImageSource { path: Some(src.to_string_lossy().into()), url: None };
        set_thumb(t.path(), "lib:42", &s).unwrap();
        let m1 = std::fs::metadata(thumb_file(t.path(), "lib:42", "jpg")).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        set_thumb(t.path(), "lib:42", &s).unwrap();
        let m2 = std::fs::metadata(thumb_file(t.path(), "lib:42", "jpg")).unwrap().modified().unwrap();
        assert_eq!(m1, m2, "thumb should not be rewritten when file already exists");
    }

    #[test]
    fn remove_thumb_deletes_file_silently_if_absent() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        remove_thumb(t.path(), "missing").unwrap(); // no error
        std::fs::write(thumb_file(t.path(), "lib:1", "jpg"), b"x").unwrap();
        remove_thumb(t.path(), "lib:1").unwrap();
        assert!(!thumb_file(t.path(), "lib:1", "jpg").exists());
    }

    #[test]
    fn an_svg_cover_is_stored_as_cover_svg_and_replaces_the_jpg() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        assert_eq!(set_cover(t.path(), Some(&jpg_source(t.path()))).unwrap().as_deref(), Some("cover.jpg"));
        assert_eq!(set_cover(t.path(), Some(&svg_source(t.path()))).unwrap().as_deref(), Some("cover.svg"));
        assert_eq!(std::fs::read(cover_path(t.path(), "cover.svg")).unwrap(), SVG_LOGO);
        assert!(!cover_file(t.path()).exists());
        // And back: a raster cover removes the SVG.
        assert_eq!(set_cover(t.path(), Some(&jpg_source(t.path()))).unwrap().as_deref(), Some("cover.jpg"));
        assert!(cover_file(t.path()).exists());
        assert!(!cover_path(t.path(), "cover.svg").exists());
    }

    #[test]
    fn a_failed_or_cleared_cover_removes_an_svg_cover_too() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        set_cover(t.path(), Some(&svg_source(t.path()))).unwrap();
        let dead = ImageSource { path: Some(t.path().join("gone.svg").to_string_lossy().into()), url: None };
        assert!(set_cover(t.path(), Some(&dead)).is_err());
        assert!(existing_cover(t.path()).is_none());

        set_cover(t.path(), Some(&svg_source(t.path()))).unwrap();
        set_cover(t.path(), None).unwrap();
        assert!(existing_cover(t.path()).is_none());
    }

    #[test]
    fn a_cover_whose_write_fails_leaves_no_cover_behind() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        set_cover(t.path(), Some(&svg_source(t.path()))).unwrap();
        // A directory where cover.jpg goes makes the rename over it fail.
        std::fs::create_dir(cover_file(t.path())).unwrap();
        std::fs::write(cover_file(t.path()).join("x"), b"x").unwrap();
        assert!(set_cover(t.path(), Some(&jpg_source(t.path()))).is_err());
        assert!(!cover_path(t.path(), "cover.svg").exists(), "the previous play's SVG cover is gone");
    }

    #[test]
    fn set_cover_skips_when_source_is_the_svg_cover_itself() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        set_cover(t.path(), Some(&svg_source(t.path()))).unwrap();
        let own = ImageSource { path: Some(cover_path(t.path(), "cover.svg").to_string_lossy().into()), url: None };
        assert_eq!(set_cover(t.path(), Some(&own)).unwrap(), None);
        assert!(cover_path(t.path(), "cover.svg").exists());
    }

    #[test]
    fn an_svg_over_the_cap_is_refused() {
        let t = tmp();
        let mut big = b"<svg xmlns=\"http://www.w3.org/2000/svg\">".to_vec();
        big.resize(PASSTHROUGH_MAX_BYTES + 1, b' ');
        big.extend_from_slice(b"</svg>");
        let src = t.path().join("big.svg");
        std::fs::write(&src, &big).unwrap();
        let s = ImageSource { path: Some(src.to_string_lossy().into()), url: None };
        assert!(set_cover(t.path(), Some(&s)).is_err());
        assert!(set_thumb(t.path(), "radio://big", &s).is_err());
        assert!(existing_cover(t.path()).is_none());
        assert!(existing_thumb(t.path(), "radio://big").is_none());
    }

    #[test]
    fn read_reports_the_cover_file_that_exists() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        let mut m = sample_manifest();
        // Older builds always wrote `cover.jpg` here.
        m.cover = Some("cover.jpg".into());
        write(t.path(), Some(&m), None).unwrap();
        set_cover(t.path(), Some(&svg_source(t.path()))).unwrap();
        assert_eq!(read(t.path()).unwrap().manifest.unwrap().cover.as_deref(), Some("cover.svg"));

        set_cover(t.path(), Some(&jpg_source(t.path()))).unwrap();
        assert_eq!(read(t.path()).unwrap().manifest.unwrap().cover.as_deref(), Some("cover.jpg"));

        // No cover on disk: the manifest's name stands (the placeholder shows).
        set_cover(t.path(), None).unwrap();
        assert_eq!(read(t.path()).unwrap().manifest.unwrap().cover.as_deref(), Some("cover.jpg"));

        // A manifest without a cover gets none, whatever is on disk.
        write(t.path(), Some(&sample_manifest()), None).unwrap();
        set_cover(t.path(), Some(&svg_source(t.path()))).unwrap();
        assert_eq!(read(t.path()).unwrap().manifest.unwrap().cover, None);
    }

    #[test]
    fn read_reports_the_newer_cover_when_an_old_one_could_not_be_removed() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        let mut m = sample_manifest();
        m.cover = Some("cover.jpg".into());
        write(t.path(), Some(&m), None).unwrap();
        // A stale cover.jpg the last save couldn't delete, then the current SVG.
        std::fs::write(cover_file(t.path()), b"old").unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
        std::fs::File::options().write(true).open(cover_file(t.path())).unwrap().set_modified(old).unwrap();
        std::fs::write(cover_path(t.path(), "cover.svg"), SVG_LOGO).unwrap();
        assert_eq!(read(t.path()).unwrap().manifest.unwrap().cover.as_deref(), Some("cover.svg"));
    }

    #[test]
    fn an_svg_thumb_is_stored_found_kept_and_removed() {
        let t = tmp();
        ensure_dirs(t.path()).unwrap();
        let key = "radio://kexp";
        let name = set_thumb(t.path(), key, &svg_source(t.path())).unwrap();
        assert_eq!(name, thumb_filename(key, "svg"));
        assert_eq!(std::fs::read(thumb_file(t.path(), key, "svg")).unwrap(), SVG_LOGO);
        assert!(!thumb_file(t.path(), key, "jpg").exists());

        // Already there: named, not rewritten as a .jpg.
        assert_eq!(set_thumb(t.path(), key, &jpg_source(t.path())).unwrap(), name);
        assert!(!thumb_file(t.path(), key, "jpg").exists());

        assert_eq!(existing_thumbs(t.path(), &[key.to_string()]), vec![(key.to_string(), name.clone())]);

        let mut m = sample_manifest();
        m.tracks = vec![referenced_track(key)];
        write(t.path(), Some(&m), None).unwrap();
        std::fs::write(folder(t.path()).join(THUMBS_DIR).join("orphan.svg"), b"x").unwrap();
        gc(t.path()).unwrap();
        assert!(thumb_file(t.path(), key, "svg").exists(), "gc keeps a live .svg thumb");
        assert!(!folder(t.path()).join(THUMBS_DIR).join("orphan.svg").exists());

        remove_thumb(t.path(), key).unwrap();
        assert!(existing_thumb(t.path(), key).is_none());
    }
}
