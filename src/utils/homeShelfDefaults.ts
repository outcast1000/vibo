/**
 * What a plugin may say about how its Home shelf starts: on or off for a user
 * who never chose (`defaultVisible`), and one line for Customize Home
 * (`description`). Both are optional and only defaults — the user's own
 * choice in `homeShelfVisibility` always wins (see `isShelfVisible`).
 */

/** The longest description kept; a plugin's text is cut there. */
export const SHELF_DESCRIPTION_MAX = 160;

export interface ShelfPresentation {
  defaultVisible?: boolean;
  description?: string;
}

/** The presentation fields of a plugin's shelf descriptor (manifest or
 *  `registerShelf`), cleaned: `defaultVisible` only when it is a real boolean,
 *  `description` as one trimmed line of plain text. Fields a plugin didn't
 *  send (or sent garbage for) are left out, so older plugins are unchanged. */
export function shelfPresentation(descriptor: { defaultVisible?: unknown; description?: unknown }): ShelfPresentation {
  const out: ShelfPresentation = {};
  if (typeof descriptor.defaultVisible === "boolean") out.defaultVisible = descriptor.defaultVisible;
  if (typeof descriptor.description === "string") {
    const line = descriptor.description.replace(/\s+/g, " ").trim().slice(0, SHELF_DESCRIPTION_MAX);
    if (line) out.description = line;
  }
  return out;
}

/** Shelf key → its plugin's default, for the shelves that declare one. The
 *  key is `useHome.shelfKey`'s `pluginId:shelfId`. */
export type ShelfDefaults = Record<string, boolean>;

export function pluginShelfDefaults(
  pluginShelves: ReadonlyArray<{ pluginId: string; shelfId: string; defaultVisible?: boolean }>,
): ShelfDefaults {
  const out: ShelfDefaults = {};
  for (const p of pluginShelves) {
    if (typeof p.defaultVisible === "boolean") out[`${p.pluginId}:${p.shelfId}`] = p.defaultVisible;
  }
  return out;
}
