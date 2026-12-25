// Plugin accounts (`contributes.account` + `api.account.set`): who is signed in
// to each plugin's service, kept by the host so Settings → General → Accounts
// can show it — and offer Sign in / Sign out — without reading any plugin's
// storage or knowing its view ids. Vibo Mobile hosts the same contract.
//
// Pure: the shape check, the stored record, the expiry rule and the rows the
// Settings section draws. usePlugins keeps the state; App renders it.

import type {
  PluginAccountState,
  PluginAccountUser,
  PluginManifestAccount,
} from "../types/plugin";

/** What the host keeps per plugin, persisted as the `pluginAccounts` store key. */
export interface StoredAccount {
  state: "signedIn" | "signedOut" | "expired";
  /** The signed-in user, or for `expired` the last one known. */
  user?: PluginAccountUser;
  /** For `expired`: what the plugin said, shown under the row. */
  message?: string;
  /** When this state was recorded, unix ms. */
  updatedAt: number;
}

export type PluginAccounts = Record<string, StoredAccount>;

export const PLUGIN_ACCOUNTS_KEY = "pluginAccounts";

/** How long after the host ran a plugin's `signOutAction` a `signedOut` still
 *  counts as the user's own. Any later one — with a user known before — is a
 *  session the service dropped, so it is stored as `expired`. */
export const USER_SIGN_OUT_WINDOW_MS = 60_000;

const MAX_NAME = 120;
const MAX_MESSAGE = 300;
const MAX_URL = 2048;

function cleanText(raw: unknown, max: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** http(s) only: the avatar is drawn by the webview and the page is opened
 *  with the OS, so nothing else may get through. */
function cleanUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > MAX_URL) return undefined;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch {
    // Not a URL: the field is dropped, the rest of the user kept.
    return undefined;
  }
}

function cleanUser(raw: unknown): PluginAccountUser | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const name = cleanText(r.name, MAX_NAME);
  if (!name) return undefined;
  const user: PluginAccountUser = { name };
  const avatarUrl = cleanUrl(r.avatarUrl);
  if (avatarUrl) user.avatarUrl = avatarUrl;
  const url = cleanUrl(r.url);
  if (url) user.url = url;
  return user;
}

/** Check what a plugin passed to `api.account.set`. Throws a TypeError naming
 *  what is wrong — the call is the plugin's, so it should hear about it. */
export function parseAccountState(raw: unknown): PluginAccountState {
  if (!raw || typeof raw !== "object") {
    throw new TypeError("account.set: pass { state: \"signedIn\" | \"signedOut\" | \"expired\", … }");
  }
  const r = raw as Record<string, unknown>;
  switch (r.state) {
    case "signedIn": {
      const user = cleanUser(r.user);
      if (!user) throw new TypeError("account.set: \"signedIn\" needs user.name");
      return { state: "signedIn", user };
    }
    case "signedOut":
      return { state: "signedOut" };
    case "expired": {
      const out: PluginAccountState = { state: "expired" };
      const user = cleanUser(r.user);
      if (user) out.user = user;
      const message = cleanText(r.message, MAX_MESSAGE);
      if (message) out.message = message;
      return out;
    }
    default:
      throw new TypeError(`account.set: unknown state ${JSON.stringify(r.state)} (signedIn, signedOut or expired)`);
  }
}

/** The record to keep after a plugin reported `incoming`.
 *
 *  - `signedIn` replaces everything.
 *  - `expired` keeps the last known user when the plugin names none.
 *  - `signedOut` the user started (the host ran the plugin's `signOutAction`
 *    within `USER_SIGN_OUT_WINDOW_MS`) is a sign-out. Any other `signedOut`
 *    while a user was known (signed in, or already expired) is a session the
 *    service dropped: `expired`, keeping that user. With nobody known before
 *    it is just signed out — a plugin reporting "no session" at startup. */
export function nextAccount(
  prev: StoredAccount | undefined,
  incoming: PluginAccountState,
  opts: { now: number; signOutStartedAt?: number | null },
): StoredAccount {
  const { now } = opts;
  if (incoming.state === "signedIn") {
    return { state: "signedIn", user: incoming.user, updatedAt: now };
  }
  if (incoming.state === "expired") {
    const user = incoming.user ?? prev?.user;
    return {
      state: "expired",
      ...(user ? { user } : {}),
      ...(incoming.message ? { message: incoming.message } : {}),
      updatedAt: now,
    };
  }
  const started = opts.signOutStartedAt;
  const userStarted = started != null && now - started >= 0 && now - started <= USER_SIGN_OUT_WINDOW_MS;
  if (!userStarted) {
    // Already expired (with or without a user): keep it, time and message, until
    // the user signs in or signs out.
    if (prev?.state === "expired") return prev;
    if (prev?.state === "signedIn" && prev.user) return { state: "expired", user: prev.user, updatedAt: now };
  }
  return { state: "signedOut", updatedAt: now };
}

/** Two records say the same thing (ignoring when) — a repeat report is not a change. */
export function sameAccount(a: StoredAccount | undefined, b: StoredAccount): boolean {
  if (!a) return false;
  return a.state === b.state
    && a.message === b.message
    && a.user?.name === b.user?.name
    && a.user?.avatarUrl === b.user?.avatarUrl
    && a.user?.url === b.user?.url;
}

/** Read the persisted map back, dropping anything malformed. */
export function coercePluginAccounts(raw: unknown): PluginAccounts {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: PluginAccounts = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    let parsed: PluginAccountState;
    try {
      parsed = parseAccountState(v);
    } catch (e) {
      console.error(`Dropping the stored account of plugin ${id}:`, e);
      continue;
    }
    const updatedAt = typeof v.updatedAt === "number" && Number.isFinite(v.updatedAt) ? v.updatedAt : 0;
    out[id] = { ...parsed, updatedAt } as StoredAccount;
  }
  return out;
}

/** The manifest's `contributes.account`, when it is usable. */
export function declaredAccount(contributes: { account?: unknown } | undefined): PluginManifestAccount | null {
  const a = contributes?.account;
  if (!a || typeof a !== "object") return null;
  const r = a as Record<string, unknown>;
  const label = cleanText(r.label, MAX_NAME);
  const signInAction = typeof r.signInAction === "string" ? r.signInAction.trim() : "";
  const signOutAction = typeof r.signOutAction === "string" ? r.signOutAction.trim() : "";
  if (!label || !signInAction || !signOutAction) return null;
  return { label, signInAction, signOutAction };
}

/** What `api.account.set` checks before anything is kept: the plugin must
 *  declare `contributes.account`, and the state must be well-formed. Throws
 *  (in the plugin's call) naming what is missing. */
export function checkAccountReport(contributes: { account?: unknown } | undefined, raw: unknown): PluginAccountState {
  if (!declaredAccount(contributes)) {
    throw new Error("account.set: declare contributes.account { label, signInAction, signOutAction } in the manifest first");
  }
  return parseAccountState(raw);
}

/** One row of Settings → General → Accounts. */
export interface AccountRow {
  pluginId: string;
  label: string;
  /** The plugin is running, so Sign in / Sign out can reach it. */
  active: boolean;
  account: StoredAccount | null;
}

/** Every installed plugin that declares an account, in the plugin list's order.
 *  An account whose plugin is switched off is still shown (the last known
 *  user), but its buttons can't reach anything until it is turned on. */
export function accountRows(
  plugins: ReadonlyArray<{ id: string; status: string; manifest: { contributes?: { account?: unknown } } }>,
  accounts: PluginAccounts,
): AccountRow[] {
  const rows: AccountRow[] = [];
  for (const p of plugins) {
    const declared = declaredAccount(p.manifest.contributes);
    if (!declared) continue;
    rows.push({
      pluginId: p.id,
      label: declared.label,
      active: p.status === "active",
      account: accounts[p.id] ?? null,
    });
  }
  return rows;
}

/** The status line under an account row. */
export function describeAccount(account: StoredAccount | null): { text: string; tone: "success" | "warning" | "muted" } {
  if (!account || account.state === "signedOut") return { text: "Not signed in", tone: "muted" };
  if (account.state === "signedIn") return { text: "Signed in", tone: "success" };
  return { text: account.message ?? "Sign-in expired — sign in again", tone: "warning" };
}
