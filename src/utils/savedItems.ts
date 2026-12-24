// api.saved — what crosses the IPC boundary and how applied changes are told
// to their owners. Values travel as JSON text to Rust (db/saved_items.rs) and
// as parsed values to plugins.

import type { SavedItemsChange, SyncedSavedItem } from "../types/plugin";

/** A saved item as the backend speaks it: the value as JSON text. */
export interface RawSyncedSavedItem {
  collection: string;
  key: string;
  value: string | null;
  changedAt: number;
}

function parseValue(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    // Rust checks every value is JSON before storing it, so this is a bug.
    console.error("Failed to read a saved item's value:", e);
    return null;
  }
}

export function fromRawSavedItem(raw: RawSyncedSavedItem): SyncedSavedItem {
  return { collection: raw.collection, key: raw.key, value: parseValue(raw.value), changedAt: raw.changedAt };
}

/** A sync provider's item for the backend. `undefined` and `null` both mean a
 *  removal; a time that isn't a number becomes 0, which never wins. */
export function toRawSavedItem(item: SyncedSavedItem): RawSyncedSavedItem {
  const value = item?.value;
  return {
    collection: String(item?.collection ?? ""),
    key: String(item?.key ?? ""),
    value: value === null || value === undefined ? null : JSON.stringify(value),
    changedAt: Number.isFinite(item?.changedAt) ? Math.floor(item.changedAt) : 0,
  };
}

/** Applied changes as one `saved:changed` per owning plugin and collection,
 *  in the order they came. */
export function groupSavedChanges(items: SyncedSavedItem[]): Array<{ pluginId: string; change: SavedItemsChange }> {
  const groups = new Map<string, { pluginId: string; change: SavedItemsChange }>();
  for (const item of items) {
    const slash = item.collection.indexOf("/");
    if (slash <= 0) continue;
    const pluginId = item.collection.slice(0, slash);
    const collection = item.collection.slice(slash + 1);
    let group = groups.get(item.collection);
    if (!group) {
      group = { pluginId, change: { collection, changes: [] } };
      groups.set(item.collection, group);
    }
    group.change.changes.push({ key: item.key, value: item.value, changedAt: item.changedAt });
  }
  return [...groups.values()];
}
