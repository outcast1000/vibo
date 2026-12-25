import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { describeAccount, type AccountRow } from "../utils/pluginAccounts";

/** Settings → General → Accounts: every plugin that declares
 *  `contributes.account`, with who is signed in (as the plugin last reported
 *  through `api.account.set`) and Sign in / Sign out buttons that run the
 *  plugin's own declared actions. Hidden when no plugin declares one. */
export function AccountsSettings({
  rows,
  onAction,
}: {
  rows: AccountRow[];
  /** Runs the plugin's declared sign-in / sign-out action. */
  onAction: (pluginId: string, which: "signIn" | "signOut") => void;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="settings-group" id="accounts">
      <div className="settings-group-title">Accounts</div>
      <div className="settings-card">
        {rows.map((row) => (
          <AccountRowView key={row.pluginId} row={row} onAction={onAction} />
        ))}
      </div>
    </div>
  );
}

function AccountRowView({ row, onAction }: { row: AccountRow; onAction: (pluginId: string, which: "signIn" | "signOut") => void }) {
  const { account } = row;
  const user = account && account.state !== "signedOut" ? account.user : undefined;
  const line = describeAccount(account);
  const signedIn = account?.state === "signedIn";
  const expired = account?.state === "expired";
  const url = user?.url;
  return (
    <div className="settings-row" data-testid={`account-${row.pluginId}`}>
      <div className="account-row-main">
        <AccountAvatar name={user?.name ?? row.label} src={user?.avatarUrl} />
        <div className="settings-row-info">
          <span className="settings-label">
            {row.label}
            {user && (
              <>
                {" · "}
                {url ? (
                  <button
                    type="button"
                    className="account-user-link"
                    onClick={() => openUrl(url).catch((e) => console.error("Failed to open the account page:", e))}
                  >
                    {user.name}
                  </button>
                ) : (
                  user.name
                )}
              </>
            )}
          </span>
          <span className={`scrobbler-status scrobbler-status--${line.tone}`}>
            <span className="scrobbler-status-dot" aria-hidden="true" />
            <span className="scrobbler-status-text">
              {row.active ? line.text : `${line.text} · Turn on ${row.label} in Extensions to sign in or out`}
            </span>
          </span>
        </div>
      </div>
      {row.active && (
        <div className="account-actions">
          {!signedIn && (
            <button type="button" className="ds-btn ds-btn--primary ds-btn--sm" onClick={() => onAction(row.pluginId, "signIn")}>
              {expired ? "Sign in again" : "Sign in"}
            </button>
          )}
          {/* An expired account can be let go of too, not only renewed. */}
          {(signedIn || expired) && (
            <button type="button" className="ds-btn ds-btn--secondary ds-btn--sm" onClick={() => onAction(row.pluginId, "signOut")}>
              Sign out
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function AccountAvatar({ name, src }: { name: string; src?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (src && failed !== src) {
    return <img className="account-avatar" src={src} alt="" onError={() => setFailed(src)} />;
  }
  return (
    <span className="account-avatar account-avatar--letter" aria-hidden="true">
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
