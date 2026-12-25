import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AccountsSettings } from "../components/AccountsSettings";
import type { AccountRow } from "../utils/pluginAccounts";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

const ALICE = { name: "alice", avatarUrl: "https://img.example/a.png", url: "https://www.last.fm/user/alice" };

function rowsOf(...rows: AccountRow[]) {
  return rows;
}

describe("Settings → Accounts", () => {
  afterEach(cleanup);

  it("is hidden when no plugin declares an account", () => {
    const { container } = render(<AccountsSettings rows={[]} onAction={() => {}} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows the signed-in user and signs out through the plugin's action", () => {
    const onAction = vi.fn();
    render(
      <AccountsSettings
        rows={rowsOf({ pluginId: "lastfm", label: "Last.fm", active: true, account: { state: "signedIn", user: ALICE, updatedAt: 1 } })}
        onAction={onAction}
      />,
    );
    expect(screen.getByText("alice")).toBeTruthy();
    expect(screen.getByText("Signed in")).toBeTruthy();
    fireEvent.click(screen.getByText("Sign out"));
    expect(onAction).toHaveBeenCalledWith("lastfm", "signOut");
  });

  it("flags an expired session and offers to sign in again", () => {
    const onAction = vi.fn();
    render(
      <AccountsSettings
        rows={rowsOf({ pluginId: "lastfm", label: "Last.fm", active: true, account: { state: "expired", user: ALICE, message: "Last.fm rejected the session", updatedAt: 1 } })}
        onAction={onAction}
      />,
    );
    expect(screen.getByText("Last.fm rejected the session")).toBeTruthy();
    fireEvent.click(screen.getByText("Sign in again"));
    expect(onAction).toHaveBeenCalledWith("lastfm", "signIn");
    // …or let it go: Sign out clears an expired account for good.
    fireEvent.click(screen.getByText("Sign out"));
    expect(onAction).toHaveBeenCalledWith("lastfm", "signOut");
  });

  it("offers no buttons for a plugin that isn't running", () => {
    render(
      <AccountsSettings
        rows={rowsOf({ pluginId: "community", label: "Vibo Community", active: false, account: null })}
        onAction={() => {}}
      />,
    );
    expect(screen.queryByText("Sign in")).toBeNull();
    expect(screen.getByText(/Turn on Vibo Community in Extensions/)).toBeTruthy();
  });

  it("falls back to a letter when the avatar can't load", () => {
    const { container } = render(
      <AccountsSettings
        rows={rowsOf({ pluginId: "lastfm", label: "Last.fm", active: true, account: { state: "signedIn", user: ALICE, updatedAt: 1 } })}
        onAction={() => {}}
      />,
    );
    const img = container.querySelector("img.account-avatar")!;
    fireEvent.error(img);
    expect(container.querySelector(".account-avatar--letter")?.textContent).toBe("A");
  });
});
