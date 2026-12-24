import { useCallback, useEffect, useRef, useState } from "react";
import { store } from "../store";
import { useLatestRef } from "../hooks/useLatestRef";
import { resolveImageSrc } from "../utils/resolveImageUrl";
import { TrackArtFallback } from "./TrackArtFallback";
import {
  CONTINUITY_DISMISSED_KEY,
  continuityPlan,
  continuitySessionKey,
  continuitySongLine,
  continuitySubtitle,
  visibleContinuitySession,
  type ContinuitySession,
} from "../utils/continuity";
import type { Collection } from "../types";

/** A window regaining focus asks again at most this often. */
export const CONTINUITY_FOCUS_THROTTLE_MS = 30_000;

export interface ContinueCardProps {
  /** Home is on screen: it asks when it comes on screen, never while hidden. */
  isVisible: boolean;
  /** Bumped when a plugin registers / drops its continuity handler. */
  providerVersion: number;
  /** usePlugins' `fetchContinuitySession`. */
  fetchSession: () => Promise<ContinuitySession | null>;
  /** This machine's collections, for the server-ref match (the subtitle). */
  collections: Pick<Collection, "kind" | "url" | "enabled">[];
  /** Album cover of the playing entry, if the image cache has one. */
  albumImageFor: (name: string, artistName?: string) => string | null;
  onContinue: (session: ContinuitySession) => void;
}

/** "Continue from Pixel 8": what another of the user's devices left playing
 *  (utils/continuity.ts). Asked when Home comes on screen, when a plugin
 *  starts or stops answering, and when the window regains focus (at most
 *  every 30s) — never on a poll. Hidden when no plugin has a session. A
 *  click replaces the queue with the session (App's `handleContinueSession`)
 *  and puts the card away; × puts it away until a newer session arrives. */
export function ContinueCard({ isVisible, providerVersion, fetchSession, collections, albumImageFor, onContinue }: ContinueCardProps) {
  const [session, setSession] = useState<ContinuitySession | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const askGen = useRef(0);
  const lastAskAt = useRef(0);
  const fetchRef = useLatestRef(fetchSession);

  useEffect(() => {
    store
      .get<string>(CONTINUITY_DISMISSED_KEY)
      .then((k) => {
        if (typeof k === "string") setDismissedKey((cur) => cur ?? k);
      })
      .catch((e) => console.error("Failed to read the dismissed Continue card:", e));
  }, []);

  const ask = useCallback(() => {
    const gen = ++askGen.current;
    lastAskAt.current = Date.now();
    fetchRef.current()
      .then((s) => {
        if (gen !== askGen.current) return;
        setSession(s);
        setNow(Date.now());
      })
      .catch((e) => console.error("Failed to ask for a session to continue:", e));
  }, [fetchRef]);

  // Home coming on screen, and a provider (un)registering while it is.
  useEffect(() => {
    if (isVisible) ask();
  }, [isVisible, providerVersion, ask]);

  // The window coming back: the phone may have played something meanwhile.
  useEffect(() => {
    if (!isVisible) return;
    const onFocus = () => {
      if (Date.now() - lastAskAt.current >= CONTINUITY_FOCUS_THROTTLE_MS) ask();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isVisible, ask]);

  const shown = visibleContinuitySession(session, dismissedKey);

  // "5 min ago" moves while the card is on screen: a once-a-minute text update.
  useEffect(() => {
    if (!isVisible || !shown) return;
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [isVisible, shown]);

  if (!shown) return null;

  const dismiss = () => {
    const key = continuitySessionKey(shown);
    setDismissedKey(key);
    store.set(CONTINUITY_DISMISSED_KEY, key).catch((e) => console.error("Failed to save the dismissed Continue card:", e));
  };

  const plan = continuityPlan(shown, collections);
  const entry = shown.entries[shown.index];
  const art = entry.albumName ? resolveImageSrc(albumImageFor(entry.albumName, (entry.albumArtistName || entry.artistName) ?? undefined)) : null;

  return (
    <div className="continue-card" data-testid="continue-card">
      <button
        type="button"
        className="continue-card-main"
        onClick={() => {
          dismiss();
          onContinue(shown);
        }}
        title={`Play where ${shown.deviceName} left off`}
      >
        <span className="continue-card-art">
          {art ? (
            <img src={art} alt="" />
          ) : (
            <TrackArtFallback
              track={{ artist_name: entry.artistName, media_type: entry.mediaType ?? null }}
              size={null}
              className="continue-card-fallback"
            />
          )}
        </span>
        <span className="continue-card-text">
          <span className="continue-card-label">Continue from {shown.deviceName}</span>
          <span className="continue-card-song">{continuitySongLine(shown)}</span>
          <span className="continue-card-sub">{continuitySubtitle(shown, plan, Math.floor(now / 1000))}</span>
        </span>
        <span className="continue-card-play" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
        </span>
      </button>
      <button type="button" className="continue-card-close" aria-label="Not now" title="Not now" onClick={dismiss}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}
