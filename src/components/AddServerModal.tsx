import { useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { track as trackTelemetry } from "../telemetry";
import { MEDIA_SERVER_LABELS, type MediaServerKind } from "../queueEntry";
import { ServerConnectProgress } from "./ServerConnectProgress";

const KIND_HINTS: Record<MediaServerKind, string> = {
  subsonic: "Navidrome, Gonic, Airsonic, Ampache or any Subsonic-compatible server.",
  jellyfin: "Your Jellyfin or Emby server's music libraries. Vibo stores a sign-in token, never the password.",
};

/** Under every server URL field: what to type (mirrors Rust's
 *  `user_url::resolve_server_url`, which finds the scheme). */
export const SERVER_URL_HINT =
  "Address and port, e.g. nas:8096 — no need for http:// or https://: Vibo tries https first, and http only once it has checked the server is there.";

const KIND_TAB_LABELS: Record<MediaServerKind, string> = {
  subsonic: "Subsonic / Navidrome",
  jellyfin: "Jellyfin / Emby",
};

const TEST_COMMANDS: Record<MediaServerKind, string> = {
  subsonic: "subsonic_test_connection",
  jellyfin: "jellyfin_test_connection",
};

interface MediaServerFormProps {
  onAdded: () => void;
  /** Extra buttons rendered before Test/Connect (e.g. the modal's Cancel). */
  leadingActions?: ReactNode;
  initialKind?: MediaServerKind;
  initialName?: string;
  initialUrl?: string;
  initialUsername?: string;
  initialPassword?: string;
}

/**
 * The media-server connect form (server kind + fields + test + connect),
 * shared by AddServerModal and the onboarding wizard's music-source step.
 */
export function MediaServerForm({
  onAdded,
  leadingActions,
  initialKind = "subsonic",
  initialName = "",
  initialUrl = "",
  initialUsername = "",
  initialPassword = "",
}: MediaServerFormProps) {
  const [kind, setKind] = useState<MediaServerKind>(initialKind);
  const [name, setName] = useState(initialName);
  const [url, setUrl] = useState(initialUrl);
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState(initialPassword);
  const [testing, setTesting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  // When the running Test / Connect started (null = none): drives the progress line.
  const [busySince, setBusySince] = useState<number | null>(null);

  // Jellyfin lets an account have no password; Subsonic always needs one.
  const canTest = !!(url.trim() && username.trim() && (kind === "jellyfin" || password.trim()));
  // A Jellyfin password goes as typed — spaces can be part of it. (Subsonic's
  // has always been trimmed; left as it was.)
  const sentPassword = kind === "jellyfin" ? password : password.trim();

  async function handleTest() {
    if (!canTest) return;
    setTesting(true);
    setStatus(null);
    setBusySince(Date.now());
    try {
      // "Connected successfully to <url>" — names the scheme Vibo found.
      const result = await invoke<string>(TEST_COMMANDS[kind], {
        url: url.trim(),
        username: username.trim(),
        password: sentPassword,
      });
      setStatus(result);
    } catch (e) {
      console.error(`Failed to test ${MEDIA_SERVER_LABELS[kind]} server connection:`, e);
      setStatus(`Failed: ${e}`);
    } finally {
      setTesting(false);
      setBusySince(null);
    }
  }

  async function handleConnect() {
    if (!canTest) return;
    setConnecting(true);
    setStatus(null);
    setBusySince(Date.now());
    try {
      await invoke("add_collection", {
        kind,
        name: name.trim() || url.trim(),
        url: url.trim(),
        username: username.trim(),
        password: sentPassword,
      });
      trackTelemetry("collection_added", { kind });
      onAdded();
    } catch (e) {
      console.error(`Failed to connect to ${MEDIA_SERVER_LABELS[kind]} server:`, e);
      setStatus(`Failed: ${e}`);
    } finally {
      setConnecting(false);
      setBusySince(null);
    }
  }

  function clearStatus() {
    setStatus(null);
  }

  return (
    <>
      <div className="ds-tabs ds-tabs--compact" role="tablist" aria-label="Server type">
        {(["subsonic", "jellyfin"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={kind === k}
            className={`ds-tab${kind === k ? " active" : ""}`}
            onClick={() => { setKind(k); clearStatus(); }}
          >
            {KIND_TAB_LABELS[k]}
          </button>
        ))}
      </div>
      <p className="modal-hint">{KIND_HINTS[kind]}</p>
      <div className="modal-field">
        <label>Display Name</label>
        <input
          className="ds-input"
          type="text"
          placeholder="My Server"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="modal-field">
        <label>Server URL</label>
        <input
          className="ds-input"
          type="text"
          placeholder={kind === "jellyfin" ? "http://nas:8096" : "http://nas:4533"}
          value={url}
          onChange={(e) => { setUrl(e.target.value); clearStatus(); }}
        />
        <div className="modal-field-hint">{SERVER_URL_HINT}</div>
      </div>
      <div className="modal-field">
        <label>Username</label>
        <input
          className="ds-input"
          type="text"
          value={username}
          onChange={(e) => { setUsername(e.target.value); clearStatus(); }}
        />
      </div>
      <div className="modal-field">
        <label>Password</label>
        <input
          className="ds-input"
          type="password"
          value={password}
          onChange={(e) => { setPassword(e.target.value); clearStatus(); }}
        />
      </div>
      <ServerConnectProgress startedAt={busySince} />
      {status && busySince === null && (
        <div className={`modal-status ${status.startsWith("Connected") ? "modal-status-ok" : "modal-status-err"}`}>
          {status}
        </div>
      )}
      <div className="ds-modal-actions">
        {leadingActions}
        <button className="ds-btn ds-btn--ghost" onClick={handleTest} disabled={testing || connecting || !canTest}>
          {testing ? "Testing..." : "Test"}
        </button>
        <button className="ds-btn ds-btn--primary" onClick={handleConnect} disabled={connecting || !canTest}>
          {connecting ? "Connecting..." : "Connect"}
        </button>
      </div>
    </>
  );
}

interface AddServerModalProps {
  onAdded: () => void;
  onClose: () => void;
  initialKind?: MediaServerKind;
  initialName?: string;
  initialUrl?: string;
  initialUsername?: string;
  initialPassword?: string;
}

export function AddServerModal({ onAdded, onClose, ...initial }: AddServerModalProps) {
  return (
    <div className="ds-modal-overlay">
      <div className="ds-modal" onClick={(e) => e.stopPropagation()}>
        <h2 className="ds-modal-title">Add Music Server</h2>
        <MediaServerForm
          onAdded={onAdded}
          leadingActions={
            <button className="ds-btn ds-btn--ghost" onClick={onClose}>
              Cancel
            </button>
          }
          {...initial}
        />
      </div>
    </div>
  );
}
