/**
 * The mark on the playing row in every track list and the queue: a static ▶,
 * or ❚❚ while paused, in the accent colour (owner pick, 2026-12-07). The accent
 * means "playing" and nothing else — selection and hover are neutral greys —
 * so the playing row can't be mistaken for a selected one. Static: nothing
 * animates.
 */
export function NowPlayingMark({ paused = false }: { paused?: boolean }) {
  return (
    <span
      className={`now-playing-mark${paused ? " is-paused" : ""}`}
      role="img"
      aria-label={paused ? "Paused" : "Playing"}
      title={paused ? "Paused" : "Playing"}
    >
      <svg viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
        {paused ? (
          <>
            <rect x="1.5" y="1" width="2.6" height="8" rx="0.6" />
            <rect x="5.9" y="1" width="2.6" height="8" rx="0.6" />
          </>
        ) : (
          <path d="M2 1l7.2 4L2 9z" />
        )}
      </svg>
    </span>
  );
}
