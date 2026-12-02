/** One `server-connect-step` event from the backend
 *  (`commands/collections.rs` → `resolve_server_url_announced`). */
export interface ServerConnectStep {
  step: "probe" | "sign-in";
  /** The address being asked; never carries `user:pass@`. */
  url: string;
}

/** Elapsed time is shown only once the wait is long enough to wonder about. */
export const SHOW_ELAPSED_AFTER_SECS = 2;

/** What the connect dialog says while it waits. `https://` is always asked
 *  first; an `http://` probe therefore means https wasn't the server. */
export function serverConnectStepText(step: ServerConnectStep | null, elapsedSecs: number): string {
  let text: string;
  if (!step) text = "Connecting…";
  else if (step.step === "sign-in") text = `Signing in at ${step.url}…`;
  else if (step.url.startsWith("http://")) text = `Not found over https — checking ${step.url}…`;
  else text = `Looking for the server at ${step.url}…`;
  return elapsedSecs >= SHOW_ELAPSED_AFTER_SECS ? `${text} ${Math.floor(elapsedSecs)}s` : text;
}
