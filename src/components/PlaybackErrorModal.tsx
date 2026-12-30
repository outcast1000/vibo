import { useEffect, useState } from "react";

interface Props {
  error: string;
  trackTitle: string | null;
  onDismiss: () => void;
  onSkip: () => void;
  /** Opens the diagnostic report, prefilled with this failure. */
  onReportProblem: () => void;
  /** The track's drive isn't connected and Vibo knows its share: mount it and
   * play the track again. Rejects with the reason it didn't connect. */
  onConnect?: () => Promise<void>;
  /** The failed track is a live station with a website (`stationWebsite`):
   * open it in the browser — often the way to listen on a network that blocks
   * the stream (issue #181). Absent: no button. */
  onOpenWebsite?: () => void;
}

const AUTO_SKIP_SECS = 15;

export default function PlaybackErrorModal({ error, trackTitle, onDismiss, onSkip, onReportProblem, onConnect, onOpenWebsite }: Props) {
  const [remaining, setRemaining] = useState(AUTO_SKIP_SECS);
  const [reported, setReported] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [openedWebsite, setOpenedWebsite] = useState(false);

  // Hold the auto-skip once the user opens a report, starts connecting the
  // drive or opens the station's website: skipping this dialog out from under
  // them would take the failure details — or the track they're reconnecting
  // for — with it, and start the next track over the site they went to.
  const paused = reported || connecting || connectError != null || openedWebsite;

  async function handleConnect() {
    if (!onConnect) return;
    setConnecting(true);
    setConnectError(null);
    try {
      await onConnect();
    } catch (e) {
      console.error("Failed to connect drive:", e);
      setConnectError(String(e));
    } finally {
      setConnecting(false);
    }
  }

  useEffect(() => {
    if (paused) return;
    const interval = setInterval(() => {
      setRemaining((r) => {
        if (r <= 1) {
          clearInterval(interval);
          onSkip();
          return 0;
        }
        return r - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [paused]);

  return (
    <div className="ds-modal-overlay">
      <div className="ds-modal" onClick={(e) => e.stopPropagation()}>
        <h2 className="ds-modal-title">Playback Failed</h2>
        {trackTitle && <p className="playback-error-track">{trackTitle}</p>}
        <p className="playback-error-message">{error}</p>
        {connecting && <p className="playback-error-countdown">Connecting the drive — answer the Finder if it asks for a password…</p>}
        {connectError && <p className="playback-error-message">{connectError}</p>}
        {!paused && (
          <p className="playback-error-countdown">
            Skipping to next track in {remaining}s...
          </p>
        )}
        <div className="ds-modal-actions">
          <button
            className="ds-btn ds-btn--ghost"
            onClick={() => { setReported(true); onReportProblem(); }}
          >
            Report a problem
          </button>
          <button className="ds-btn ds-btn--ghost" onClick={onDismiss}>
            Dismiss
          </button>
          {onOpenWebsite && (
            <button
              className="ds-btn ds-btn--secondary"
              onClick={() => { setOpenedWebsite(true); onOpenWebsite(); }}
            >
              Open the station's website
            </button>
          )}
          {onConnect ? (
            <>
              <button className="ds-btn ds-btn--secondary" onClick={onSkip} disabled={connecting}>
                Skip Now
              </button>
              <button className="ds-btn ds-btn--primary" onClick={handleConnect} disabled={connecting}>
                {connecting ? "Connecting…" : "Connect"}
              </button>
            </>
          ) : (
            <button className="ds-btn ds-btn--primary" onClick={onSkip}>
              Skip Now
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
