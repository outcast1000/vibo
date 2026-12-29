import type { Collection, CollectionStats } from "../types";
import type { ResyncProgress, ResyncComplete } from "../hooks/useEventListeners";
import { collectionKindLabel, formatDurationCoarse, formatFileSize, formatRelativeTime, formatUpdateInterval } from "../utils";
import { fractionWidth, resyncFraction, resyncModeLabel, resyncStatusText } from "../utils/resyncProgress";
import { isMediaServerKind } from "../queueEntry";
import "./CollectionsView.css";

function formatResyncStats(added: number, removed: number): string {
  const parts: string[] = [];
  if (added > 0) parts.push(`${added} added`);
  if (removed > 0) parts.push(`${removed} removed`);
  return parts.length > 0 ? parts.join(", ") : "no changes";
}

/** A server collection's dot. While it resyncs its stored error is the last
 * attempt's, about to be replaced, so the dot says "syncing" rather than red. */
function getConnectionStatus(c: Collection, resyncing: boolean): "connected" | "error" | "unknown" | "syncing" | null {
  if (!isMediaServerKind(c.kind)) return null;
  if (resyncing) return "syncing";
  if (c.last_sync_error) return "error";
  if (c.last_synced_at !== null) return "connected";
  return "unknown";
}

interface CollectionsViewProps {
  collections: Collection[];
  onToggleEnabled: (collection: Collection) => void;
  onCheckConnection: (collectionId: number) => void;
  /** Mount the network share a local collection is on (shown while its drive
   * isn't connected and Vibo knows the share). */
  onConnectDrive: (collection: Collection) => void;
  connectingDriveId: number | null;
  onResync: (collectionId: number) => void;
  /** Full rescan (local collections only): re-reads every file's tags, mtime
   * fast path bypassed. Slower than Resync; the fix for external tag edits and
   * for merging compilations after the ALBUMARTIST update. */
  onFullRescan: (collectionId: number) => void;
  /** One-shot post-update hint: suggest a Full rescan so tagged compilations
   * merge under their album artist. Shown until dismissed. */
  showAlbumArtistHint: boolean;
  onDismissAlbumArtistHint: () => void;
  checkingConnectionId: number | null;
  connectionResult: { collectionId: number; ok: boolean; message: string } | null;
  resyncProgress: ResyncProgress | null;
  resyncComplete: ResyncComplete | null;
  onEdit: (collection: Collection) => void;
  onRemove: (collection: Collection) => void;
  onAddFolder: () => void;
  onShowAddServer: () => void;
  onAddMusicSource: () => void;
  onPublish: (collection: Collection) => void;
  onOpenFolder: (path: string) => void;
  onOpenUrl: (url: string) => void;
  statsMap: Map<number, CollectionStats>;
}

export function CollectionsView({
  collections,
  onToggleEnabled,
  onCheckConnection,
  onConnectDrive,
  connectingDriveId,
  onResync,
  onFullRescan,
  showAlbumArtistHint,
  onDismissAlbumArtistHint,
  checkingConnectionId,
  connectionResult,
  resyncProgress,
  resyncComplete,
  onEdit,
  onRemove,
  onAddFolder,
  onShowAddServer,
  onAddMusicSource,
  onPublish,
  onOpenFolder,
  onOpenUrl,
  statsMap,
}: CollectionsViewProps) {
  const hasLocalCollections = collections.some((c) => c.kind === "local");
  return (
    <div className="collections-view">
      {showAlbumArtistHint && hasLocalCollections && (
        <div className="collections-view-hint">
          <span>
            Album artist support was added — run <strong>Full Rescan</strong> on your
            local folders so tagged compilations merge under one album.
          </span>
          <button
            className="collections-view-action-btn"
            onClick={onDismissAlbumArtistHint}
            title="Dismiss this hint"
          >
            Dismiss
          </button>
        </div>
      )}
      {collections.length === 0 ? (
        <div className="collections-empty">
          <p>No collections yet. Add a folder or server to get started.</p>
        </div>
      ) : (
        <div className="collections-grid">
          {collections.map((c) => {
            // From the click (a "connecting" placeholder) until the run ends.
            const resyncing = resyncProgress?.collectionId === c.id;
            // The last run's result, only when it is this collection's.
            const complete = resyncComplete?.collectionId === c.id ? resyncComplete : null;
            const status = getConnectionStatus(c, resyncing);
            const stats = statsMap.get(c.id);
            return (
              <div key={c.id} className={`collections-view-card${!c.enabled ? " collections-view-card-disabled" : ""}`}>
                <div className="collections-view-card-header">
                  <button
                    className={`collection-enable-toggle ${c.enabled ? "collection-enable-toggle-on" : ""}`}
                    onClick={() => onToggleEnabled(c)}
                    title={c.enabled ? "Disable" : "Enable"}
                    aria-label={`${c.enabled ? "Disable" : "Enable"} ${c.name}`}
                  >
                    {c.enabled ? "On" : "Off"}
                  </button>
                  <span className={`collection-kind collection-kind-${c.kind}`}>
                    {collectionKindLabel(c.kind, c.server_flavor, c.is_network)}
                  </span>
                  <span className="collections-view-card-name" title={c.path || c.url || c.name}>
                    {c.name}
                  </span>
                  {status && (
                    <span
                      className={`collections-view-status collections-view-status-${status}`}
                      title={status === "syncing" ? "Syncing…" : c.last_sync_error ? `Error: ${c.last_sync_error}` : status === "connected" ? "Connected" : "Unknown"}
                    />
                  )}
                </div>
                <div className="collections-view-card-details">
                  {stats && stats.track_count > 0 && (
                    <span className="collections-view-detail">
                      {stats.track_count.toLocaleString()} tracks{stats.video_count > 0 && ` (${stats.video_count} video${stats.video_count !== 1 ? "s" : ""})`}
                      {" · "}{formatFileSize(stats.total_size)}
                      {" · "}{formatDurationCoarse(stats.total_duration)}
                    </span>
                  )}
                  {c.path && <span className="collections-view-detail" title={c.path}>{c.path}</span>}
                  {c.url && <span className="collections-view-detail">{c.url}</span>}
                  {/* A failed sync stamps `last_synced_at` with the attempt but keeps the
                      last *successful* run's duration, so the two never share a line. */}
                  {c.last_synced_at && !c.last_sync_error && (
                    <span className="collections-view-detail">
                      Synced {formatRelativeTime(c.last_synced_at)}
                      {c.last_sync_duration_secs != null && <> in {formatDurationCoarse(c.last_sync_duration_secs)}</>}
                    </span>
                  )}
                  {/* While the resync row below shows this sync's error, it is the same
                      failure — show it once, there. While a resync runs, the stored error is
                      the last attempt's: the row shows the new run instead. */}
                  {c.last_sync_error && !resyncing && !complete?.error && (
                    <span className="collections-view-detail collections-view-detail-error" title={c.last_sync_error}>
                      {c.last_synced_at ? <>Sync failed {formatRelativeTime(c.last_synced_at)}: </> : "Error: "}
                      {c.last_sync_error}
                    </span>
                  )}
                  {c.auto_update && (
                    <span className="collections-view-detail">Auto-update every {formatUpdateInterval(c.auto_update_interval_mins, "short")}</span>
                  )}
                </div>
                {(resyncing || complete) && (
                  <div className="collection-resync-status">
                    <div className={`collection-progress-bar-track${complete?.error ? " collection-progress-error" : complete ? " collection-progress-done" : ""}`}>
                      <div
                        className={`collection-progress-bar-fill ds-motion-essential${resyncProgress && resyncFraction(resyncProgress) == null ? " collection-progress-indeterminate" : ""}`}
                        style={{ width: complete ? "100%" : resyncProgress ? fractionWidth(resyncFraction(resyncProgress)) : undefined }}
                      />
                    </div>
                    <span className="collection-progress-text">
                      {complete?.error
                        ? <span title={complete.error}>Error: {complete.error}</span>
                        : complete
                        ? `Complete — ${formatResyncStats(complete.newTracks, complete.removedTracks)}`
                        : resyncProgress
                        ? `${resyncModeLabel(resyncProgress)} · ${resyncStatusText(resyncProgress)}`
                        : null}
                    </span>
                  </div>
                )}
                <div className="collections-view-card-actions">
                  {c.kind === "local" && c.mount_source && c.last_sync_error && !c.is_network && (
                    <button
                      className={`collections-view-action-btn ${connectingDriveId === c.id ? "collections-view-action-checking" : ""}`}
                      onClick={() => onConnectDrive(c)}
                      disabled={connectingDriveId != null || resyncProgress != null}
                      title={`Connect ${c.mount_source}`}
                    >
                      {connectingDriveId === c.id ? "Connecting..." : "Connect"}
                    </button>
                  )}
                  {c.kind === "local" && c.path && (
                    <button
                      className="collections-view-action-btn"
                      onClick={() => onOpenFolder(c.path!)}
                      title="Open folder in file manager"
                    >
                      Open Folder
                    </button>
                  )}
                  {c.kind === "local" && (
                    <button
                      className="collections-view-action-btn"
                      onClick={() => onPublish(c)}
                      title="Publish as a shareable music source"
                    >
                      Publish
                    </button>
                  )}
                  {isMediaServerKind(c.kind) && c.url && (
                    <button
                      className="collections-view-action-btn"
                      onClick={() => onOpenUrl(c.url!)}
                      title="Open server in browser"
                    >
                      Go to Server
                    </button>
                  )}
                  {(c.kind === "local" || isMediaServerKind(c.kind) || c.kind === "manifest") && (
                    <button
                      className={`collections-view-action-btn ${resyncing || complete ? "collections-view-action-checking" : ""}`}
                      onClick={() => onResync(c.id)}
                      disabled={resyncProgress != null || (resyncComplete != null && !resyncComplete.error)}
                      title="Resync"
                    >
                      {resyncing ? "Resyncing…" : "Resync"}
                    </button>
                  )}
                  {c.kind === "local" && (
                    <button
                      className="collections-view-action-btn"
                      onClick={() => onFullRescan(c.id)}
                      disabled={resyncProgress != null || (resyncComplete != null && !resyncComplete.error)}
                      title="Re-read every file's tags, including unchanged files (slower than Resync)"
                    >
                      Full Rescan
                    </button>
                  )}
                  {isMediaServerKind(c.kind) && (
                    <button
                      className={`collections-view-action-btn ${checkingConnectionId === c.id ? "collections-view-action-checking" : ""}`}
                      onClick={() => onCheckConnection(c.id)}
                      disabled={checkingConnectionId === c.id}
                      title="Check connection"
                    >
                      {checkingConnectionId === c.id ? "Checking..." : "Check Connection"}
                    </button>
                  )}
                  <button
                    className="collections-view-action-btn"
                    onClick={() => onEdit(c)}
                    title="Edit"
                  >
                    Edit
                  </button>
                  <button
                    className="collections-view-action-btn collections-view-action-btn-danger"
                    onClick={() => onRemove(c)}
                    title="Remove"
                  >
                    Remove
                  </button>
                </div>
                {connectionResult && connectionResult.collectionId === c.id && (
                  <div className={`collections-view-feedback ${connectionResult.ok ? "collections-view-feedback-ok" : "collections-view-feedback-err"}`}>
                    {connectionResult.message}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="collections-view-add-buttons">
        <button className="add-folder-btn" onClick={onAddFolder}>+ Add Folder</button>
        <button className="add-folder-btn" onClick={onShowAddServer}>+ Add Server</button>
        <button className="add-folder-btn" onClick={onAddMusicSource}>+ Add Music Source</button>
      </div>
    </div>
  );
}
