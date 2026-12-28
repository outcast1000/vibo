import type { MenuItemSpec } from "../nativeMenu";
import type { QueueTrack } from "../types";
import { toPluginTarget } from "../types/contextMenu";
import type { PluginContextMenuTarget, PluginMenuItem } from "../types/plugin";
import { isLocalTrack } from "../queueEntry";
import { buildPluginMenuSpecs, mergeHostAction, splitSharedActions } from "./pluginMenuGroups";
import { buildGetFromProvidersSpec, type ProviderChoice } from "./providerMenus";
import { buildRatingMenuSpecs } from "./ratingMenu";

/** What the song rows run. `menuItems` is `plugins.menuItems` — already
 *  filtered by the user's Contributions toggles, never the raw list. */
export interface SongMenuDeps {
  rating: number;
  like: () => void;
  dislike: () => void;
  startRadio: () => void;
  playAlbum: (albumTitle: string) => void;
  lyricsProviders: ProviderChoice[];
  getLyrics: (providerKey: string | null) => void;
  menuItems: PluginMenuItem[];
  dispatch: (pluginId: string, actionId: string, target: PluginContextMenuTarget) => void;
  /** Rows for where the song plays from, after Get lyrics. */
  sourceSpecs?: MenuItemSpec[];
  /** Download the copy that is playing, from where it plays (`decideDownload`).
   *  Only the player bar passes it, and only for the playing track: `source`
   *  names where the copy comes from ("Subsonic", "yt-dlp", "web address"). */
  download?: { source: string; run: () => void };
}

/**
 * The rows about a song, shared by the player bar's right-click menu (the song
 * playing, or on the air) and a live station's timeline (a song heard
 * earlier): Rating, radio, full album, lyrics, then the plugins' track items
 * (Universal Track Actions) — shared actions (Download, …) beside the host's
 * own, the rest in a section at the bottom. The playing copy's download joins
 * the plugins' downloads under one row ("Download ▸ This copy (Subsonic) /
 * yt-dlp"), or stands alone as "Download (Subsonic)".
 */
export function buildSongMenuSpecs(song: QueueTrack, d: SongMenuDeps): MenuItemSpec[] {
  const specs: MenuItemSpec[] = [
    { kind: "submenu", text: "Rating", items: buildRatingMenuSpecs(d.rating, { like: d.like, dislike: d.dislike }) },
  ];
  const target = toPluginTarget({ kind: "track", trackId: song.libraryId ?? undefined, title: song.title, artistName: song.artist_name ?? null, albumTitle: song.album_title ?? null, isLocal: isLocalTrack(song) });
  // A plugin radio or full album joins the library one under a single row
  // ("Start radio ▸ Library / Last.fm"); the rest follow below.
  const radio = mergeHostAction(
    { action: "radio", text: "Start radio from this track", run: d.startRadio },
    d.menuItems.filter((mi) => mi.targets.includes("track")), target, d.dispatch,
  );
  specs.push(radio.spec);
  let pluginItems = radio.rest;
  const albumTitle = song.album_title;
  if (albumTitle) {
    const album = mergeHostAction(
      { action: "play-full-album", text: "Play Full Album", run: () => d.playAlbum(albumTitle) },
      pluginItems, target, d.dispatch,
    );
    specs.push(album.spec);
    pluginItems = album.rest;
  }
  specs.push(buildGetFromProvidersSpec("Get lyrics", d.lyricsProviders, d.getLyrics));
  if (d.sourceSpecs) specs.push(...d.sourceSpecs);
  if (d.download) {
    const download = mergeHostAction(
      { action: "download", text: `Download (${d.download.source})`, leaf: `This copy (${d.download.source})`, run: d.download.run },
      pluginItems, target, d.dispatch,
    );
    specs.push(download.spec);
    pluginItems = download.rest;
  }
  const { shared, plain } = splitSharedActions(pluginItems);
  specs.push(...buildPluginMenuSpecs(shared, target, d.dispatch));
  const pluginSpecs = buildPluginMenuSpecs(plain, target, d.dispatch);
  if (pluginSpecs.length > 0) specs.push({ kind: "separator" }, ...pluginSpecs);
  return specs;
}
