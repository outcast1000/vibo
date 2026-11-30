import { useCallback, useState, useSyncExternalStore } from "react";

/**
 * Which rows a native context menu is acting on, for as long as it is open.
 *
 * A native menu has no DOM, so nothing on the page said which rows it would
 * act on — with a selection and a playing row on screen, the user had to
 * guess. A list arms a token on right-click (`armMenuTarget`) and remembers
 * which of its rows the menu is for; `showNativeMenu` claims the armed token
 * when it opens and releases it when it closes. A row is a menu target while
 * `useActiveMenuTarget()` equals the token its list armed.
 *
 * Arming is consumed by the next menu that opens, and expires after
 * `ARM_TTL_MS`: a right-click whose handler ends up showing no menu must not
 * leave its rows outlined under some later, unrelated menu (a hero ⋯).
 */
const ARM_TTL_MS = 3000;

let seq = 0;
let armed: { token: number; at: number } | null = null;
let active: number | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

/** Called by a list on right-click; returns the token its rows match on. */
export function armMenuTarget(): number {
  const token = ++seq;
  armed = { token, at: Date.now() };
  return token;
}

/** Called by `showNativeMenu` as the menu opens. Returns the claimed token
 *  (null when nothing was armed recently) to hand back to `releaseMenuTarget`. */
export function claimMenuTarget(now = Date.now()): number | null {
  const claim = armed && now - armed.at <= ARM_TTL_MS ? armed.token : null;
  armed = null;
  if (claim !== active) {
    active = claim;
    emit();
  }
  return claim;
}

/** Called by `showNativeMenu` once the menu has closed. */
export function releaseMenuTarget(claim: number | null): void {
  // A newer menu may already hold the slot; only clear our own claim.
  if (claim !== null && active === claim) {
    active = null;
    emit();
  }
}

export function getActiveMenuTarget(): number | null {
  return active;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The token of the rows an open native menu acts on, or null. */
export function useActiveMenuTarget(): number | null {
  return useSyncExternalStore(subscribe, getActiveMenuTarget, getActiveMenuTarget);
}

/**
 * A list's side of the menu target, for lists keyed by a row key `K`: `arm`
 * on right-click with the keys the menu will act on, then `rowClass(keys, i)`
 * gives row i its outline classes while that menu is open.
 */
export function useMenuTarget<K>() {
  const [target, setTarget] = useState<{ token: number; keys: Set<K> } | null>(null);
  const active = useActiveMenuTarget();
  const open = target !== null && active === target.token;
  const arm = useCallback((keys: Iterable<K>) => {
    setTarget({ token: armMenuTarget(), keys: new Set(keys) });
  }, []);
  const isTarget = (k: K | undefined) => open && k !== undefined && target!.keys.has(k);
  const rowClass = (keys: readonly K[], i: number) =>
    menuTargetClass(isTarget(keys[i]), i > 0 && isTarget(keys[i - 1]), isTarget(keys[i + 1]));
  return { arm, rowClass, open };
}

/** For a run of rows where `isTarget(i)` marks the menu's rows: the classes
 *  that draw one outline around each contiguous block (the row edge shared
 *  with a neighbouring target row is left open). */
export function menuTargetClass(isTarget: boolean, prevIsTarget: boolean, nextIsTarget: boolean): string {
  if (!isTarget) return "";
  return ` menu-target${prevIsTarget ? " menu-target--join-up" : ""}${nextIsTarget ? " menu-target--join-down" : ""}`;
}
