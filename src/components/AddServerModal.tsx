import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { track as trackTelemetry } from "../telemetry";
import { MEDIA_SERVER_LABELS, type MediaServerKind } from "../queueEntry";
import { ServerConnectProgress } from "./ServerConnectProgress";
import { useLatestRef } from "../hooks/useLatestRef";

/** Under every server URL field: what to type (mirrors Rust's
 *  `user_url::resolve_server_url`, which finds the scheme). */
export const SERVER_URL_HINT =
  "Address and port, e.g. nas:8096 — no need for http:// or https://: Vibo tries https first, and http only once it has checked the server is there.";

const TEST_COMMANDS: Record<MediaServerKind, string> = {
  subsonic: "subsonic_test_connection",
  jellyfin: "jellyfin_test_connection",
};

const MANUAL_KIND_LABELS: Record<MediaServerKind, string> = {
  subsonic: "Subsonic / Navidrome",
  jellyfin: "Jellyfin / Emby",
};

/** What `detect_media_server` answers (`server_detect.rs`). */
export interface DetectedServer {
  kind: MediaServerKind;
  product: string;
  version: string | null;
  serverName: string | null;
}

/** How long the URL must sit still before it is probed. */
const DETECT_DEBOUNCE_MS = 700;

/**
 * Whether a half-typed address looks finished enough to probe while the user
 * is still in the field: a scheme, a port or a dotted host. A bare name such
 * as `nas` is probed when the field loses focus instead — probing every pause
 * would send DNS lookups and requests to `music.exa` on the way to
 * `music.example.com`.
 */
export function urlLooksComplete(url: string): boolean {
  const u = url.trim();
  if (!u) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i.test(u)) return true;
  const host = u.split("/")[0];
  if (/:\d+$/.test(host)) return true;
  // A dotted host with something after the last dot ("nas.lan", "10.0.0.2").
  return /\.[a-z0-9-]{2,}$/i.test(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

type Detection =
  | { state: "idle" }
  | { state: "detecting"; url: string }
  | { state: "found"; url: string; server: DetectedServer }
  | { state: "failed"; url: string; message: string };

/** "Navidrome 0.53.3 · Subsonic", "Jellyfin 10.10.3", "Subsonic". */
export function describeServer(s: DetectedServer): string {
  const version = s.version ? ` ${s.version.split(" ")[0]}` : "";
  // Name the protocol when the product isn't it (Navidrome speaks Subsonic).
  const family = s.kind === "subsonic" && s.product !== "Subsonic" ? " · Subsonic" : "";
  return `${s.product}${version}${family}`;
}

const UNKNOWN_KIND = "Failed: couldn't tell what kind of server this is — pick the type above";

type ResolvedServer = { kind: MediaServerKind; serverName: string | null };

interface MediaServerFormProps {
  onAdded: () => void;
  /** Extra buttons rendered before Test/Connect (e.g. the modal's Cancel). */
  leadingActions?: ReactNode;
  /** A hint from a deep link: used only when detection can't tell. */
  initialKind?: MediaServerKind;
  initialName?: string;
  initialUrl?: string;
  initialUsername?: string;
  initialPassword?: string;
}

/**
 * The media-server connect form, shared by AddServerModal and the onboarding
 * wizard's music-source step. The user types an address and a sign-in; the
 * server type (the Subsonic family, or Jellyfin / Emby) is detected from the
 * address without sending the password anywhere (`detect_media_server`). The
 * manual choice appears when detection fails, when a sign-in fails, or when
 * the user says the detected type is wrong — and a pick overrides detection.
 */
export function MediaServerForm({
  onAdded,
  leadingActions,
  initialKind,
  initialName = "",
  initialUrl = "",
  initialUsername = "",
  initialPassword = "",
}: MediaServerFormProps) {
  const [name, setName] = useState(initialName);
  const [url, setUrl] = useState(initialUrl);
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState(initialPassword);
  // The user's own pick; overrides detection.
  const [chosenKind, setChosenKind] = useState<MediaServerKind | null>(null);
  const [showTypePicker, setShowTypePicker] = useState(false);
  const [detection, setDetection] = useState<Detection>({ state: "idle" });
  const [testing, setTesting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  // When the running Test / Connect started (null = none): drives the progress line.
  const [busySince, setBusySince] = useState<number | null>(null);
  // Bumped per probe, so a slow answer for an earlier URL never lands.
  const detectGenRef = useRef(0);
  // The probe running for a URL, so Test / Connect wait on it, not start another.
  const inflightRef = useRef<{ url: string; gen: number; promise: Promise<DetectedServer | null> } | null>(null);

  const trimmedUrl = url.trim();
  const latestUrlRef = useLatestRef(trimmedUrl);
  const detected = detection.state === "found" && detection.url === trimmedUrl ? detection.server : null;
  const detecting = detection.state === "detecting" && detection.url === trimmedUrl;
  const detectError = detection.state === "failed" && detection.url === trimmedUrl ? detection.message : null;
  // A deep link's kind stands in only while detection has no answer.
  const kind: MediaServerKind | null = chosenKind ?? detected?.kind ?? initialKind ?? null;
  const pickerVisible = showTypePicker || !!detectError;

  function runDetect(target: string): Promise<DetectedServer | null> {
    const running = inflightRef.current;
    if (running && running.url === target) return running.promise;
    const gen = ++detectGenRef.current;
    setDetection({ state: "detecting", url: target });
    const promise = (async () => {
      try {
        const server = await invoke<DetectedServer>("detect_media_server", { url: target });
        if (gen === detectGenRef.current) setDetection({ state: "found", url: target, server });
        return server;
      } catch (e) {
        console.error("Failed to detect the server type:", e);
        if (gen === detectGenRef.current) setDetection({ state: "failed", url: target, message: String(e) });
        return null;
      } finally {
        if (inflightRef.current?.gen === gen) inflightRef.current = null;
      }
    })();
    inflightRef.current = { url: target, gen, promise };
    return promise;
  }

  // Probe the address once the user stops typing — when it looks finished.
  useEffect(() => {
    // An emptied field drops any probe in flight; an old answer for another
    // URL is ignored by the url checks above, so no state reset is needed.
    if (!trimmedUrl) {
      detectGenRef.current++;
      return;
    }
    if (!urlLooksComplete(trimmedUrl)) return;
    const timer = window.setTimeout(() => { void runDetect(trimmedUrl); }, DETECT_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [trimmedUrl]);

  /** What to sign in as, for the URL as it was when Test / Connect was
   *  pressed: the user's pick, else the detected type (waiting on, or
   *  starting, the probe), else a deep link's kind. `"stale"` when the field
   *  changed while waiting — the answer no longer describes it. */
  async function resolveServer(target: string): Promise<ResolvedServer | "stale" | null> {
    if (chosenKind) return { kind: chosenKind, serverName: detected?.serverName ?? null };
    if (detected) return detected;
    if (!(detectError && initialKind)) {
      // This render's `detected` is stale once we probe here, so use the answer.
      const server = await runDetect(target);
      if (latestUrlRef.current !== target) return "stale";
      if (server) return server;
    }
    return initialKind ? { kind: initialKind, serverName: null } : null;
  }

  const canTest = !!(trimmedUrl && username.trim());
  const busy = testing || connecting;

  /** The password to send for `k`, or null (with the reason shown). A
   *  Jellyfin password goes as typed — spaces can be part of it, and an
   *  account may have none. Subsonic always needs one (trimmed, as before). */
  function passwordFor(k: MediaServerKind): string | null {
    if (k === "jellyfin") return password;
    if (!password.trim()) {
      setStatus("Failed: a Subsonic server needs a password");
      return null;
    }
    return password.trim();
  }

  async function handleTest() {
    if (!canTest) return;
    setTesting(true);
    setStatus(null);
    setBusySince(Date.now());
    const target = trimmedUrl;
    try {
      const server = await resolveServer(target);
      if (server === "stale") return;
      if (!server) { setStatus(UNKNOWN_KIND); return; }
      const sentPassword = passwordFor(server.kind);
      if (sentPassword === null) return;
      // "Connected successfully to <url>" — names the scheme Vibo found.
      const result = await invoke<string>(TEST_COMMANDS[server.kind], {
        url: target,
        username: username.trim(),
        password: sentPassword,
      });
      // Edited while signing in: the answer is about an address no longer there.
      if (latestUrlRef.current !== target) return;
      setStatus(result);
    } catch (e) {
      console.error("Failed to test the server connection:", e);
      if (latestUrlRef.current !== target) return;
      setStatus(`Failed: ${e}`);
      setShowTypePicker(true);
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
    const target = trimmedUrl;
    let k: MediaServerKind | null = null;
    try {
      const server = await resolveServer(target);
      if (server === "stale") return;
      if (!server) { setStatus(UNKNOWN_KIND); return; }
      k = server.kind;
      const sentPassword = passwordFor(k);
      if (sentPassword === null) return;
      await invoke("add_collection", {
        kind: k,
        name: name.trim() || server.serverName || target,
        url: target,
        username: username.trim(),
        password: sentPassword,
      });
      trackTelemetry("collection_added", { kind: k });
      onAdded();
    } catch (e) {
      console.error(`Failed to connect to the ${k ? MEDIA_SERVER_LABELS[k] : "music"} server:`, e);
      setStatus(`Failed: ${e}`);
      setShowTypePicker(true);
    } finally {
      setConnecting(false);
      setBusySince(null);
    }
  }

  function clearStatus() {
    setStatus(null);
  }

  let detectLine: ReactNode = SERVER_URL_HINT;
  if (detecting) {
    detectLine = (
      <span className="server-detect">
        <span className="ds-spinner ds-spinner--sm" aria-hidden="true" /> Detecting the server…
      </span>
    );
  } else if (detected) {
    detectLine = (
      <span className="server-detect">
        <span className="server-detect--ok">✓ {describeServer(detected)}</span>
        {!pickerVisible && (
          <button type="button" className="server-detect-change" onClick={() => setShowTypePicker(true)}>
            Not right? Choose the type
          </button>
        )}
      </span>
    );
  } else if (detectError) {
    detectLine = <span className="server-detect server-detect--err">{detectError}</span>;
  }

  return (
    <>
      <div className="server-supported" aria-label="Supported servers">
        <div className="server-supported-title">Works with</div>
        <ul className="server-supported-list">
          <li><strong>Jellyfin</strong> and <strong>Emby</strong></li>
          <li>
            <strong>Navidrome</strong>, <strong>Gonic</strong>, <strong>Airsonic</strong>,{" "}
            <strong>Ampache</strong> and any other Subsonic-compatible server
          </li>
        </ul>
        <div className="server-supported-note">You don't need to pick one — Vibo works out the type from the address.</div>
      </div>
      <div className="modal-field">
        <label>Server URL</label>
        <input
          className="ds-input"
          type="text"
          placeholder="nas:8096"
          value={url}
          onChange={(e) => { setUrl(e.target.value); clearStatus(); }}
          onBlur={() => {
            // A bare name ("nas") isn't probed while typing; leaving the field is the cue.
            if (trimmedUrl && !detected && !detecting && !detectError) void runDetect(trimmedUrl);
          }}
        />
        <div className="modal-field-hint" aria-live="polite">{detectLine}</div>
      </div>
      {pickerVisible && (
        <div className="modal-field">
          <label>Server type</label>
          <div className="ds-tabs ds-tabs--compact" role="radiogroup" aria-label="Server type">
            {(["subsonic", "jellyfin"] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                className={`ds-tab${kind === k ? " active" : ""}`}
                onClick={() => { setChosenKind(k); clearStatus(); }}
              >
                {MANUAL_KIND_LABELS[k]}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="modal-field">
        <label>Username</label>
        <input
          className="ds-input"
          type="text"
          autoComplete="username"
          value={username}
          onChange={(e) => { setUsername(e.target.value); clearStatus(); }}
        />
      </div>
      <div className="modal-field">
        <label>Password</label>
        <input
          className="ds-input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => { setPassword(e.target.value); clearStatus(); }}
        />
        {kind === "jellyfin" && (
          <div className="modal-field-hint">Vibo stores a sign-in token, never the password.</div>
        )}
      </div>
      <div className="modal-field">
        <label>Display Name</label>
        <input
          className="ds-input"
          type="text"
          placeholder={detected?.serverName ?? "Optional"}
          value={name}
          onChange={(e) => setName(e.target.value)}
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
        <button className="ds-btn ds-btn--ghost" onClick={handleTest} disabled={busy || !canTest}>
          {testing ? "Testing..." : "Test"}
        </button>
        <button className="ds-btn ds-btn--primary" onClick={handleConnect} disabled={busy || !canTest}>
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
