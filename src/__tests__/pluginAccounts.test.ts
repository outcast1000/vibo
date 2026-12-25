import { describe, expect, it } from "vitest";
import {
  USER_SIGN_OUT_WINDOW_MS,
  accountRows,
  checkAccountReport,
  coercePluginAccounts,
  declaredAccount,
  describeAccount,
  nextAccount,
  parseAccountState,
  sameAccount,
  type StoredAccount,
} from "../utils/pluginAccounts";
import { PERMISSION_TABLE } from "../pluginWorker/permissions";

const DECLARED = { account: { label: "Last.fm", signInAction: "lastfm-connect", signOutAction: "lastfm-disconnect" } };
const ALICE = { name: "alice", avatarUrl: "https://img.example/a.png", url: "https://www.last.fm/user/alice" };
const signedIn = (at = 1): StoredAccount => ({ state: "signedIn", user: ALICE, updatedAt: at });

describe("api.account.set: the contract", () => {
  it("is the plugin's own row: no permission", () => {
    expect("account.set" in PERMISSION_TABLE).toBe(true);
    expect(PERMISSION_TABLE["account.set"]).toBeNull();
  });

  it("refuses a plugin that didn't declare contributes.account, naming it", () => {
    expect(() => checkAccountReport({}, { state: "signedOut" })).toThrow(/contributes\.account/);
    expect(() => checkAccountReport(undefined, { state: "signedOut" })).toThrow(/contributes\.account/);
    // A half declaration is no declaration.
    expect(() => checkAccountReport({ account: { label: "X", signInAction: "in" } }, { state: "signedOut" })).toThrow(/contributes\.account/);
    expect(checkAccountReport(DECLARED, { state: "signedOut" })).toEqual({ state: "signedOut" });
  });

  it("reads the declaration", () => {
    expect(declaredAccount(DECLARED)).toEqual(DECLARED.account);
    expect(declaredAccount({ account: { label: " ", signInAction: "a", signOutAction: "b" } })).toBeNull();
  });
});

describe("parseAccountState", () => {
  it("takes the three states", () => {
    expect(parseAccountState({ state: "signedIn", user: ALICE })).toEqual({ state: "signedIn", user: ALICE });
    expect(parseAccountState({ state: "signedOut", user: ALICE })).toEqual({ state: "signedOut" });
    expect(parseAccountState({ state: "expired", message: "  Session   revoked " })).toEqual({ state: "expired", message: "Session revoked" });
  });

  it("throws on what can't be read", () => {
    expect(() => parseAccountState(null)).toThrow(TypeError);
    expect(() => parseAccountState({ state: "maybe" })).toThrow(/unknown state/);
    expect(() => parseAccountState({ state: "signedIn" })).toThrow(/user\.name/);
    expect(() => parseAccountState({ state: "signedIn", user: { name: "  " } })).toThrow(/user\.name/);
  });

  it("keeps only http(s) links", () => {
    const parsed = parseAccountState({
      state: "signedIn",
      user: { name: "bob", avatarUrl: "javascript:alert(1)", url: "file:///etc/passwd" },
    });
    expect(parsed).toEqual({ state: "signedIn", user: { name: "bob" } });
  });
});

describe("nextAccount: the expiry rule", () => {
  const now = 1_000_000;

  it("a sign-out the user started is a sign-out", () => {
    const next = nextAccount(signedIn(), { state: "signedOut" }, { now, signOutStartedAt: now - 5_000 });
    expect(next).toEqual({ state: "signedOut", updatedAt: now });
  });

  it("a signedOut nobody asked for, with a user known, is an expired session that keeps the user", () => {
    expect(nextAccount(signedIn(), { state: "signedOut" }, { now })).toEqual({ state: "expired", user: ALICE, updatedAt: now });
    // The window has passed.
    const late = nextAccount(signedIn(), { state: "signedOut" }, { now, signOutStartedAt: now - USER_SIGN_OUT_WINDOW_MS - 1 });
    expect(late.state).toBe("expired");
  });

  it("with nobody signed in before, signedOut is just signed out (a plugin's startup report)", () => {
    expect(nextAccount(undefined, { state: "signedOut" }, { now })).toEqual({ state: "signedOut", updatedAt: now });
    expect(nextAccount({ state: "signedOut", updatedAt: 1 }, { state: "signedOut" }, { now }).state).toBe("signedOut");
  });

  it("an expired account stays expired, message and all, until the user signs in or out", () => {
    const expired: StoredAccount = { state: "expired", user: ALICE, message: "Revoked", updatedAt: 5 };
    expect(nextAccount(expired, { state: "signedOut" }, { now })).toBe(expired);
    expect(nextAccount(expired, { state: "signedOut" }, { now, signOutStartedAt: now }).state).toBe("signedOut");
    expect(nextAccount(expired, { state: "signedIn", user: { name: "carol" } }, { now })).toEqual({
      state: "signedIn",
      user: { name: "carol" },
      updatedAt: now,
    });
  });

  it("an expired account without a user survives a later unprompted signedOut", () => {
    const expired: StoredAccount = { state: "expired", message: "Session revoked", updatedAt: 5 };
    expect(nextAccount(expired, { state: "signedOut" }, { now })).toBe(expired);
    expect(nextAccount(expired, { state: "signedOut" }, { now, signOutStartedAt: now }).state).toBe("signedOut");
  });

  it("an explicit expired keeps the last user when it names none", () => {
    expect(nextAccount(signedIn(), { state: "expired", message: "Error 9" }, { now })).toEqual({
      state: "expired",
      user: ALICE,
      message: "Error 9",
      updatedAt: now,
    });
  });

  it("a repeat report is not a change", () => {
    expect(sameAccount(signedIn(1), signedIn(2))).toBe(true);
    expect(sameAccount(signedIn(1), { state: "signedIn", user: { ...ALICE, name: "bob" }, updatedAt: 1 })).toBe(false);
    expect(sameAccount(undefined, signedIn())).toBe(false);
  });
});

describe("persistence and rows", () => {
  it("drops malformed stored entries", () => {
    expect(coercePluginAccounts(null)).toEqual({});
    expect(
      coercePluginAccounts({
        lastfm: { state: "signedIn", user: ALICE, updatedAt: 7 },
        broken: { state: "signedIn" },
        junk: 3,
      }),
    ).toEqual({ lastfm: { state: "signedIn", user: ALICE, updatedAt: 7 } });
  });

  it("lists every plugin declaring an account, active or not", () => {
    const plugins = [
      { id: "lastfm", status: "active", manifest: { contributes: DECLARED } },
      { id: "lyrics", status: "active", manifest: { contributes: {} } },
      { id: "community", status: "disabled", manifest: { contributes: { account: { label: "Vibo Community", signInAction: "sign-in", signOutAction: "sign-out" } } } },
    ];
    expect(accountRows(plugins, { lastfm: signedIn() })).toEqual([
      { pluginId: "lastfm", label: "Last.fm", active: true, account: signedIn() },
      { pluginId: "community", label: "Vibo Community", active: false, account: null },
    ]);
  });

  it("describes each state", () => {
    expect(describeAccount(null)).toEqual({ text: "Not signed in", tone: "muted" });
    expect(describeAccount(signedIn())).toEqual({ text: "Signed in", tone: "success" });
    expect(describeAccount({ state: "expired", updatedAt: 1 }).tone).toBe("warning");
    expect(describeAccount({ state: "expired", message: "Revoked", updatedAt: 1 }).text).toBe("Revoked");
  });
});
