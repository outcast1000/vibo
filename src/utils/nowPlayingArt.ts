import type { QueueTrack } from "../types";
import { contextImageCredit, rankContextImages, type ContextImageBatch } from "./contextImages";

/**
 * The image-provider chain the Now Playing view reads: explicit `image_url` →
 * album image → artist image. The `is*Resolved` legs are optional; without them
 * a lookup is assumed settled, which is the pre-existing behaviour.
 */
export interface NowPlayingArtLookups {
  getAlbumImage: (name: string, artistName?: string | null) => string | null;
  getArtistImage: (name: string) => string | null;
  isAlbumImageResolved?: (name: string, artistName?: string | null) => boolean;
  isArtistImageResolved?: (name: string) => boolean;
}

/** The slow camera moves "Images fill the view" gives its pictures. */
export type KenBurnsMove = "zoom-in" | "zoom-out" | "pan-left" | "pan-right";
const KEN_BURNS_MOVES: readonly KenBurnsMove[] = ["zoom-in", "pan-left", "zoom-out", "pan-right"];

/**
 * The move a picture gets, picked from its own source so it is the same move
 * every time that picture is drawn — the crossfade renders the outgoing and the
 * incoming layer from their sources, and a move picked by position would
 * switch under the outgoing picture as the incoming one arrived.
 */
export function kenBurnsMove(src: string): KenBurnsMove {
  let h = 0;
  for (let i = 0; i < src.length; i++) h = (h * 31 + src.charCodeAt(i)) | 0;
  return KEN_BURNS_MOVES[Math.abs(h) % KEN_BURNS_MOVES.length];
}

/** No slide is drawn at more than this many times its natural size, in CSS
    pixels (issue #151): past it a small cover is only a blur. The slow camera
    move's own 1.12 is on top, so a picture that just covers looks as it did. */
export const NOW_PLAYING_MAX_UPSCALE = 4;

export interface PixelSize {
  width: number;
  height: number;
}

/**
 * Whether the limit stops a picture short of covering its box. Each axis is
 * capped on its own and the picture cropped to cover what is left, so it falls
 * short as soon as either axis does.
 */
export function isSlideCapped(natural: PixelSize, box: PixelSize): boolean {
  return natural.width * NOW_PLAYING_MAX_UPSCALE < box.width
    || natural.height * NOW_PLAYING_MAX_UPSCALE < box.height;
}

/** An SVG has no meaningful pixel size, so the limit doesn't apply to it. Read
    off the source: a resolved URL (query / hash included) or a data URI. A remote
    SVG behind an address with no extension can't be told apart here, so it gets
    the limit: still sharp, only smaller. */
export function isVectorImage(src: string): boolean {
  if (/^data:/i.test(src)) return /^data:image\/svg\+xml/i.test(src);
  return /\.svg$/i.test(src.split(/[?#]/, 1)[0]);
}

/** How long each slide holds before the Now Playing surface rotates to the
    next one (issue #135). A constant, not a setting — tune here if feedback
    asks for a different pace. */
export const NOW_PLAYING_SLIDE_INTERVAL_MS = 20_000;

export interface NowPlayingSlides {
  /** Unresolved paths in slideshow order — primary (explicit `image_url`, else
      the album cover) first, the artist image second. Length 0–2; entries are
      distinct, so a track whose artist image IS its only image yields one slide
      and the slideshow degrades to the static art it always was. */
  paths: string[];
  /** Only ever true while `paths` is empty: no image has settled yet but a
      lookup is still in flight, so the surface should hold the art regime
      rather than commit to "no art". */
  pending: boolean;
}

/**
 * The Now Playing slideshow's image list (issue #135): explicit `image_url` →
 * album cover first, then the artist image — asked for **always**, not only as
 * a fallback for a missing cover, since it is the second slide. The ask itself
 * matters: `getArtistImage` is what triggers `useImageCache`'s on-demand fetch,
 * and the settle re-renders the caller, so the list grows 1 → 2 when the
 * artist image lands and rotation simply begins.
 *
 * `pending` says whether an empty list means "this track has no art" or
 * "nobody knows yet". Art decides the whole surface regime — blurred backdrop
 * with always-light text when there is art, skin gradient with skin text when
 * there isn't — and the lookups return `null` for both, so reading an in-flight
 * lookup as "no art" committed to the no-art regime and undid it a frame
 * later, which on a light skin inverted every line of text on screen.
 */
export function resolveNowPlayingSlides(
  track: QueueTrack,
  lookups: NowPlayingArtLookups,
): NowPlayingSlides {
  const albumArtist = track.album_artist_name ?? track.artist_name;
  const albumPath = !track.image_url && track.album_title
    ? lookups.getAlbumImage(track.album_title, albumArtist)
    : null;
  const primary = track.image_url ?? albumPath;
  const artistPath = track.artist_name ? lookups.getArtistImage(track.artist_name) : null;

  const paths: string[] = [];
  if (primary) paths.push(primary);
  if (artistPath && artistPath !== primary) paths.push(artistPath);
  if (paths.length > 0) return { paths, pending: false };

  const albumOut = !track.image_url && !!track.album_title
    && !(lookups.isAlbumImageResolved?.(track.album_title, albumArtist) ?? true);
  const artistOut = !!track.artist_name
    && !(lookups.isArtistImageResolved?.(track.artist_name) ?? true);
  return { paths, pending: albumOut || artistOut };
}

/** The Photos visualizer's pace: shorter than the 2-slide art slideshow's,
    since there are dozens of pictures to get through rather than two. */
export const NOW_PLAYING_PHOTO_INTERVAL_MS = 12_000;

/** Photos per track, across every source. Enough for a long song at the pace
    above (36 × 12s = 7 min) without loading pictures nobody will reach. */
export const NOW_PLAYING_PHOTO_CAP = 36;

/** One picture in the Photos slideshow, with what it must say about itself. */
export interface PhotoSlide {
  url: string;
  /** "Photographer · year · Source / licence" — listed with a link to the
      photo's page in the Now Playing "Photos and credits" dialog: Commons
      licences need it, and Getty's terms ask for the photographer and a link. */
  credit: string | null;
  /** The picture's own page (Commons file page, Getty detail page). */
  pageUrl?: string;
}

/**
 * The Photos slideshow's pictures: every provider's answer merged into one
 * list by fit (`rankContextImages` — best `relevance` first, equal fits dealt
 * round-robin across providers, repeats dropped), each with its credit line.
 */
export function photoSlidesFrom(batches: readonly ContextImageBatch[]): PhotoSlide[] {
  return rankContextImages(batches, NOW_PLAYING_PHOTO_CAP).map((img) => ({
    url: img.url,
    credit: contextImageCredit(img),
    ...(img.pageUrl ? { pageUrl: img.pageUrl } : {}),
  }));
}

export interface NowPlayingSlide {
  /** Unresolved path/URL. */
  path: string;
  /** Set for a gallery photo; null for the track's own art. */
  photo: PhotoSlide | null;
}

/** Where the slideshow is: the picture on screen, plus its index as a
    fallback for when that picture has left the list (a photo that failed to
    load). Held by picture, not by index, because the list grows while it
    plays — sources land seconds apart and are dealt round-robin — and an
    index would then point at a different picture mid-beat. */
export interface SlidePosition {
  path: string | null;
  idx: number;
}

export const SLIDESHOW_START: SlidePosition = { path: null, idx: 0 };

/** The index of the slide on screen. */
export function slideIndexAt(list: readonly NowPlayingSlide[], pos: SlidePosition): number {
  if (list.length === 0) return 0;
  if (pos.path !== null) {
    const i = list.findIndex((s) => s.path === pos.path);
    if (i >= 0) return i;
  }
  return pos.idx % list.length;
}

/** The position one tick later. */
export function nextSlidePosition(list: readonly NowPlayingSlide[], pos: SlidePosition): SlidePosition {
  if (list.length === 0) return pos;
  const idx = (slideIndexAt(list, pos) + 1) % list.length;
  return { path: list[idx].path, idx };
}

/** The art slides followed by the photos, minus any photo that repeats one. */
export function withPhotoSlides(paths: readonly string[], photos: readonly PhotoSlide[]): NowPlayingSlide[] {
  const have = new Set(paths);
  return [
    ...paths.map((path) => ({ path, photo: null })),
    ...photos.filter((p) => !have.has(p.url)).map((p) => ({ path: p.url, photo: p })),
  ];
}
