import { describe, expect, it } from "vitest";
import { fromRawSavedItem, groupSavedChanges, toRawSavedItem } from "../utils/savedItems";
import { checkPermission, describePermission } from "../pluginWorker/permissions";

describe("saved items across the IPC boundary", () => {
  it("values travel as JSON text, and null is a removal", () => {
    expect(fromRawSavedItem({ collection: "live-radio/favorites", key: "a", value: '{"name":"FIP"}', changedAt: 5 }))
      .toEqual({ collection: "live-radio/favorites", key: "a", value: { name: "FIP" }, changedAt: 5 });
    expect(fromRawSavedItem({ collection: "live-radio/favorites", key: "a", value: null, changedAt: 5 }).value).toBeNull();
    expect(toRawSavedItem({ collection: "live-radio/favorites", key: "a", value: { n: 1 }, changedAt: 7.9 }))
      .toEqual({ collection: "live-radio/favorites", key: "a", value: '{"n":1}', changedAt: 7 });
    expect(toRawSavedItem({ collection: "c/d", key: "a", value: undefined, changedAt: 1 }).value).toBeNull();
    expect(toRawSavedItem({ collection: "c/d", key: "a", value: 1, changedAt: Number.NaN }).changedAt).toBe(0);
  });

  it("applied changes reach each owner once per collection, under its own name", () => {
    const groups = groupSavedChanges([
      { collection: "live-radio/favorites", key: "a", value: 1, changedAt: 1 },
      { collection: "other/stuff", key: "b", value: null, changedAt: 2 },
      { collection: "live-radio/favorites", key: "c", value: 3, changedAt: 3 },
      { collection: "broken", key: "d", value: 4, changedAt: 4 },
    ]);
    expect(groups).toEqual([
      { pluginId: "live-radio", change: { collection: "favorites", changes: [
        { key: "a", value: 1, changedAt: 1 }, { key: "c", value: 3, changedAt: 3 },
      ] } },
      { pluginId: "other", change: { collection: "stuff", changes: [{ key: "b", value: null, changedAt: 2 }] } },
    ]);
  });
});

describe("saved items permissions", () => {
  it("a plugin's own items need nothing; the sync side needs saved:sync", () => {
    for (const path of ["saved.list", "saved.put", "saved.remove", "saved.onChanged"]) {
      expect(() => checkPermission("live-radio", [], path, [])).not.toThrow();
    }
    for (const path of ["saved.sync.listAll", "saved.sync.apply", "saved.sync.onLocalChange"]) {
      expect(() => checkPermission("community", [], path, [])).toThrow(/saved:sync/);
      expect(() => checkPermission("community", ["saved:sync"], path, [])).not.toThrow();
    }
    expect(describePermission("saved:sync").sensitive).toBe(true);
  });
});
