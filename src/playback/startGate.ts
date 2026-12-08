/**
 * "Is a play still opening this file?" — so background work on the same file
 * (the seek-preview storyboard's ffmpeg pass) waits until the player has
 * actually started, instead of competing with it for the disk at the moment it
 * matters most.
 *
 * Why it exists: a storyboard pass reading a video at the same instant mpv opens
 * it doubles the reads on a slow source. On a network share that stalled, the
 * pass and the player both blocked on it, and the next tracks queued up behind
 * the hung open for about a minute (2026-12-08 log). Holding the pass until the
 * engine shows its first frame keeps the opening reads the player's alone.
 *
 * `usePlayback` owns the state: `beginOpening` when it hands a source to the
 * engine, `endOpening` on its first `engine-playback-restart` and whenever the
 * session ends (failure, stop, the next play). Consumers only ask
 * `waitWhileOpening`, which resolves at once for any file that isn't opening —
 * so a detail page for a track that isn't playing is never held.
 *
 * Module state rather than React state: the storyboard hook runs on several
 * surfaces (the player bar, the track page, hover previews) that share no
 * provider, and none of them needs to re-render on it.
 */

let opening: { key: string; paths: Set<string> } | null = null;
const listeners = new Set<() => void>();

/** One spelling for a path, whether it arrives as `file://…`, `file:///…` or
 *  bare, with forward or back slashes (Windows queue paths mix them), and —
 *  for a Windows drive or share path, whose file system ignores case — in any
 *  case (an m3u entry's `d:` against the resolver's `D:`). */
export function normalizeGatePath(path: string): string {
  let p = path.replace(/^file:\/\//i, "").replace(/\\/g, "/");
  // `file:///D:/…` leaves a slash before the drive letter.
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
  if (/^[A-Za-z]:\//.test(p) || p.startsWith("//")) p = p.toLowerCase();
  return p;
}

function notify() {
  for (const l of [...listeners]) l();
}

/** A play of `key` is opening these files (the track's own path, and the file
 *  its resolution landed on). Replaces any earlier opening play. */
export function beginOpening(key: string, paths: Array<string | null | undefined>) {
  const set = new Set<string>();
  for (const p of paths) if (p) set.add(normalizeGatePath(p));
  opening = { key, paths: set };
  notify();
}

/** The play of `key` has started or ended. Without a key, whatever is opening
 *  is released (the session ended for any reason). */
export function endOpening(key?: string) {
  if (!opening) return;
  if (key !== undefined && opening.key !== key) return;
  opening = null;
  notify();
}

export function isOpening(path: string): boolean {
  return !!opening && opening.paths.has(normalizeGatePath(path));
}

/** Resolves once `path` is not being opened by a play (at once when it isn't).
 *  `isCancelled` is polled on every change so an abandoned waiter lets go. */
export function waitWhileOpening(path: string, isCancelled: () => boolean): Promise<void> {
  if (!isOpening(path)) return Promise.resolve();
  return new Promise(resolve => {
    const check = () => {
      if (isCancelled() || !isOpening(path)) {
        listeners.delete(check);
        resolve();
      }
    };
    listeners.add(check);
  });
}

/** Wakes waiters so they can notice their own cancellation. */
export function pokeOpeningWaiters() {
  notify();
}

/** Tests only. */
export function resetOpeningGateForTests() {
  opening = null;
  listeners.clear();
}
