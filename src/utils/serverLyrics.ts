// The built-in `core:server-lyrics` provider: the lyrics the media server
// holding a song keeps (OpenSubsonic `getLyricsBySongId`, Jellyfin
// `/Audio/{id}/Lyrics`), asked by the backend's `get_server_lyrics` — by the
// entity's path when it is a server track, else through the library's server
// copies of the song. Seeded by `ensure_builtin_rows` (db/mod.rs) after the
// song's own files and before the web providers; answered in
// usePlugins.invokeInfoFetch.
import { invoke } from "@tauri-apps/api/core";
import type { InfoEntity } from "../types/informationTypes";

/** The provider row's key. */
export const CORE_SERVER_LYRICS_PROVIDER = "core:server-lyrics";

/** Mirrors the Rust `media_server::ServerLyrics`. */
export interface ServerLyricsRow {
  text: string;
  kind: "plain" | "synced";
  server: "Subsonic" | "Jellyfin";
}

/** LyricsData-shaped value for the lyrics renderers. Not `local`: these are
 *  the server's words, so an edit is saved the ordinary way (into the song's
 *  own files when it has some, else the cache), never back to the server. */
export function serverLyricsValue(found: ServerLyricsRow): Record<string, unknown> {
  return {
    text: found.text,
    kind: found.kind,
    _meta: { providerName: `Your ${found.server} server` },
  };
}

/** The song's lyrics from its server, or null — also when the lookup fails
 *  (an offline server is a miss for the chain, which moves on). */
export async function fetchServerLyrics(
  entity: Pick<InfoEntity, "kind" | "name" | "artistName" | "path">,
): Promise<Record<string, unknown> | null> {
  if (entity.kind !== "track" || !entity.name) return null;
  try {
    const found = await invoke<ServerLyricsRow | null>("get_server_lyrics", {
      title: entity.name,
      artistName: entity.artistName || null,
      path: entity.path ?? null,
    });
    return found?.text ? serverLyricsValue(found) : null;
  } catch (e) {
    console.error("Failed to read lyrics from the server:", e);
    return null;
  }
}
