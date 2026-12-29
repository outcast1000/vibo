import type { LiveStationLines } from "../utils/liveStream";
import "./LiveSubtitle.css";

/**
 * The line under a live station's title on every playback surface (docked
 * bar, mini player, fullscreen bar): the song's artist (a link, like any
 * artist) and the station; "Live radio · <the station's text>", muted, under a
 * title that isn't a song; "Live radio" while it names nothing; and
 * " · Reconnecting…" while a dropped connection is being opened again. The
 * rule is `liveStationLines` (utils/liveStream.ts); this only draws it, in the
 * host's own link and separator classes.
 */
export function LiveSubtitle({ lines, onNavigateToArtistByName, linkClassName, sepClassName, className }: {
  lines: LiveStationLines;
  /** Opens the artist's page; without it the name is plain text. */
  onNavigateToArtistByName?: (name: string) => void;
  linkClassName: string;
  sepClassName?: string;
  className?: string;
}) {
  const artist = lines.artistName;
  return (
    <span className={`live-subtitle${lines.muted ? " live-subtitle--muted" : ""}${className ? ` ${className}` : ""}`}>
      {artist ? (
        <>
          {onNavigateToArtistByName
            ? <span className={linkClassName} onClick={() => onNavigateToArtistByName(artist)}>{artist}</span>
            : <span>{artist}</span>}
          <span className={sepClassName}> · </span>
          <span>{lines.station}</span>
        </>
      ) : (
        <span title={lines.note ?? undefined}>{lines.note ? `Live radio · ${lines.note}` : "Live radio"}</span>
      )}
      {lines.reconnecting && <span className="live-subtitle-reconnecting"> · Reconnecting…</span>}
    </span>
  );
}
