import type { DownloadQualityOption } from "../types/plugin";

const ORIGINAL_NOTE = "Downloads the file exactly as stored on the server — same format, same quality, no re-encode.";

/// Download quality/format options for built-in (non-plugin) providers.
///
/// Plugin providers declare their own options via `api.downloads.onGetQualities`
/// (e.g. YouTube "160kbps AAC/M4A", Soulseek "FLAC"). Built-in providers don't go
/// through that path, so their options live here. Returns `null` when the
/// provider isn't a known built-in — the caller then falls back to plugin
/// options or the generic default selector.
///
/// `isVideo` is whether the track being downloaded is a video: Jellyfin syncs
/// videos too, and the same untouched original is then named for what it is.
export function builtinQualityOptions(providerId: string, isVideo = false): DownloadQualityOption[] | null {
  if (providerId !== "__builtin:subsonic" && providerId !== "__builtin:jellyfin") return null;
  // Subsonic and Jellyfin download the original file untouched; the saved
  // extension is the source's real suffix (resolved server-side).
  if (isVideo && providerId === "__builtin:jellyfin") {
    return [{ value: "original", label: "Video · Source original", video: true, description: ORIGINAL_NOTE }];
  }
  return [{ value: "original", label: "Audio · Source original", description: ORIGINAL_NOTE }];
}
