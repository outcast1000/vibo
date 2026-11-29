/**
 * The "Playing" / "Paused" pill that marks the playing row in every track list
 * and the queue. Words, not an icon or a tint: the row's background belongs to
 * the selection (a solid accent block), so the playing row says what it is in
 * text and never competes with it for colour. Static — nothing animates.
 */
export function NowPlayingBadge({ paused = false }: { paused?: boolean }) {
  return (
    <span className={`now-playing-badge${paused ? " is-paused" : ""}`}>
      {paused ? "Paused" : "Playing"}
    </span>
  );
}
