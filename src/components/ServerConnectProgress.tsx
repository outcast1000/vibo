import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { serverConnectStepText, type ServerConnectStep } from "../utils/serverConnectStep";

interface ReceivedStep {
  step: ServerConnectStep;
  at: number;
}

/**
 * The connect dialogs' "what are we waiting on" line: which address is being
 * checked (https first, then http), then the sign-in, with the seconds so far.
 * A scheme-less address can take up to ~8s per address that doesn't answer.
 *
 * It listens for as long as it is mounted — registering only when a
 * connection starts would race the backend's first event — and shows only
 * steps that arrived after `startedAt`, so an earlier attempt's last step
 * can't open the next one. `null` = nothing in progress.
 */
export function ServerConnectProgress({ startedAt }: { startedAt: number | null }) {
  const [received, setReceived] = useState<ReceivedStep | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<ServerConnectStep>("server-connect-step", (event) => {
      setReceived({ step: event.payload, at: Date.now() });
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch((e) => console.error("Failed to listen for server connect steps:", e));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (startedAt === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  if (startedAt === null) return null;
  const step = received && received.at >= startedAt ? received.step : null;
  const elapsed = Math.max(0, (now - startedAt) / 1000);
  return (
    <div className="modal-status modal-status-busy" role="status" aria-live="polite">
      <span className="ds-spinner ds-spinner--sm" aria-hidden="true" />
      <span>{serverConnectStepText(step, elapsed)}</span>
    </div>
  );
}
