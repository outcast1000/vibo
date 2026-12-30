// The core of "get this info type for this entity through the plugin provider
// chain" — extracted from useInformationTypes so the detail pages and the
// control API's info.fetch run the SAME walk (priority order, first ok wins),
// persist through the same cache write, and can't drift. The hook keeps the
// UI concerns (sections state, progress rendering, empty-delay); this module
// owns the decision + the walk + the cache writes.
import { invoke } from "@tauri-apps/api/core";
import { buildEntityKey } from "../types/informationTypes";
import type { InfoEntity, InfoFetchResult, FetchProgressEntry } from "../types/informationTypes";
import { emitInfoValueChanged } from "./infoValueEvents";
import { announceLyrics } from "./lyricsEvents";
import { matchesProviderRef, parseProviderKey } from "./providerKey";
import { sameCueSong } from "./cueSheet";

export const ERROR_TTL = 3600; // 1 hour in seconds

/** A TTL no age reaches (`decideCacheAction` compares `age >= ttl`). */
export const NEVER_EXPIRES = Number.POSITIVE_INFINITY;

/** Is this stored (JSON string) lyrics value synced? Anything unreadable is not. */
export function isSyncedLyricsValue(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    return (JSON.parse(raw) as { kind?: unknown } | null)?.kind === "synced";
  } catch (e) {
    // A value that isn't JSON can't be synced lyrics; it keeps the ordinary TTL.
    console.error("Cached lyrics value is not valid JSON; treating it as unsynced:", e);
    return false;
  }
}

/** How long a cache row that depends on the user's own disk stays fresh. */
export const LOCAL_INFO_TTL = 86400; // 1 day in seconds

/** Longest a "nothing found" row stays fresh on a web-only type. A miss is not
 *  an answer: a provider may add the lyrics / bio / review tomorrow, and at the
 *  type's TTL (90 days for most) the page would keep saying "nothing" for three
 *  months. Errors are shorter still (`ERROR_TTL`, applied by decideCacheAction). */
export const MISS_TTL = 7 * 86400; // 7 days in seconds

/** The built-in local-lyrics provider row (seeded by `ensure_builtin_rows` in db/mod.rs; the
 *  frontend answers it in usePlugins.invokeInfoFetch via `get_local_lyrics`).
 *  Mirrors the image chain's `core:` rows — the prefix can never collide with
 *  a plugin id, since `:` isn't legal in a manifest id. */
export const CORE_LOCAL_LYRICS_PROVIDER = "core:local-lyrics";

/**
 * Effective TTL for ONE cached info row. The type's TTL (90 days for lyrics)
 * is right for a web answer, but once a type has a `core:` local provider the
 * answer can change on the user's own disk, so two kinds of row must expire
 * daily instead:
 *
 * - a row the LOCAL provider produced (the .lrc may have been edited), and
 * - any non-ok row (a chain-wide "no lyrics found" must not mask an .lrc the
 *   user adds tomorrow — with the old 90-day miss, a track whose lyrics were
 *   looked up once before the file existed stayed lyric-less for 3 months).
 *
 * A miss on a type with no local provider is capped at `MISS_TTL` (7 days):
 * at the type's TTL a song looked up before LRCLIB had it, or an artist whose
 * bio was written later, stayed empty for 90 days.
 *
 * Ok rows from web providers — including a user's manual edit, which is
 * saved under the web row — are never re-asked (`NEVER_EXPIRES`) when they are
 * synced lyrics, so lrclib isn't asked daily and an edit or import isn't
 * clobbered; plain lyrics and every other type keep their manifest TTL.
 */
export function cacheTtlForRow(
  providers: Array<[string, number]>,
  integerId: number,
  status: string | null,
  typeTtl: number,
  typeId?: string,
  rawValue?: string | null,
): number {
  const rowIsCore = providers.some(
    ([pluginId, id]) => id === integerId && pluginId.startsWith("core:"),
  );
  // Synced lyrics never go stale: they are the same words next year, and
  // re-asking the providers would only risk swapping a good copy (an import,
  // an edit) for whatever they answer today. Plain lyrics keep the type TTL —
  // they are the best answer so far, and a provider may have synced ones by
  // then. The local-file row (the .lrc can change on disk) and misses keep
  // expiring too.
  if (typeId === "lyrics" && status === "ok" && !rowIsCore && isSyncedLyricsValue(rawValue)) return NEVER_EXPIRES;
  const hasCore = providers.some(([pluginId]) => pluginId.startsWith("core:"));
  if (rowIsCore || (hasCore && status !== "ok")) return Math.min(typeTtl, LOCAL_INFO_TTL);
  if (status !== "ok") return Math.min(typeTtl, MISS_TTL);
  return typeTtl;
}

/**
 * An ok answer the chain should not stop at: plain lyrics. Synced beats plain
 * wherever it comes from, so a plain answer is held as a fallback while the
 * walk asks the rest of the chain for a synced version — otherwise plain text
 * embedded in a file (the local provider runs first) would hide the synced
 * lyrics a web provider has. Plain still wins when nobody further down has
 * synced.
 */
export function isProvisionalAnswer(typeId: string, value: unknown): boolean {
  return typeId === "lyrics" && (value as { kind?: unknown } | null)?.kind === "plain";
}

export type CacheAction = "render" | "render_and_refetch" | "loading" | "empty";

/** What to do with a cached info value: render it, render-but-refresh (stale
 *  ok), fetch (no usable cache), or show nothing (fresh not_found/error). */
export function decideCacheAction(
  status: string | null,
  fetchedAt: number | null,
  ttl: number,
  now: number,
): CacheAction {
  if (status === null || fetchedAt === null) return "loading";
  const age = now - fetchedAt;
  const effectiveTtl = status === "error" ? ERROR_TTL : ttl;
  const stale = age >= effectiveTtl;

  if (status === "ok") return stale ? "render_and_refetch" : "render";
  // not_found or error
  return stale ? "loading" : "empty";
}

export type InvokeInfoFetch = (
  pluginId: string,
  infoTypeId: string,
  entity: InfoEntity,
  onFetchUrl?: (url: string) => void,
) => Promise<InfoFetchResult>;

export interface FetchChainOpts {
  typeId: string;
  /** The type's provider chain in priority order: [pluginId, integerId]. */
  providers: Array<[string, number]>;
  entity: InfoEntity;
  entityKey: string;
  invokeInfoFetch: InvokeInfoFetch;
  /** pluginId → display name for progress entries; falls back to the id. */
  pluginNames?: Map<string, string>;
  /** Called with the running step list after every change (same array,
   *  mutated) — the hook renders it; headless callers omit it. */
  onProgress?: (steps: FetchProgressEntry[]) => void;
  /** Every provider of the type, when `providers` is a narrowed walk (a pinned
   *  fetch). Their rows are the ones to drop afterwards: a pinned write that
   *  left another provider's row behind gave the entity two cached values for
   *  one type, and readers keep whichever the map met last. Defaults to
   *  `providers`. */
  allProviders?: Array<[string, number]>;
  /** `false`: a walk that ends in an error writes nothing — no error row, no
   *  stale-row cleanup. For a side lookup (tag suggestions) whose failure must
   *  not blank the detail page's tab for `ERROR_TTL`. Answers (`ok`,
   *  `not_found`) are cached either way. Default `true`. */
  cacheErrors?: boolean;
}

/** A provider the walk asked that came back with an error (or threw). */
export interface InfoFetchFailure {
  /** The provider row's key (`lrclib`, `lyrics/lrclib`, `core:local-lyrics`). */
  providerId: string;
  /** Its display name. */
  name: string;
  message?: string;
}

/** A provider row, named for display. */
export interface InfoFetchProvider {
  providerId: string;
  name: string;
}

/** Longest provider reason shown in a sentence; the rest is in the console. */
const FAILURE_REASON_MAX = 160;

/** "Genius couldn't answer: rate limited" / "Genius and LRCLIB couldn't
 *  answer" — for a status line. Empty for no failures. */
export function describeInfoFailures(failures: InfoFetchFailure[]): string {
  if (failures.length === 0) return "";
  const reason = (f: InfoFetchFailure) => {
    const m = f.message?.trim();
    return m && m.length <= FAILURE_REASON_MAX ? m : null;
  };
  if (failures.length === 1) {
    const r = reason(failures[0]);
    return `${failures[0].name} couldn't answer${r ? `: ${r}` : ""}`;
  }
  const parts = failures.map((f) => { const r = reason(f); return r ? `${f.name} (${r})` : f.name; });
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]} couldn't answer`;
}

/** Walk the provider chain (first ok wins), persist the outcome into the
 *  shared cache (`info_upsert_value`) and drop other providers' stale rows.
 *  Never throws — a provider that throws is recorded as an error step and the
 *  walk moves on, like one that answered an error. `failures` lists every
 *  provider that errored, with its reason, so a caller can say which one. */
export async function fetchInfoThroughChain(
  opts: FetchChainOpts,
): Promise<{ result: InfoFetchResult; usedIntegerId: number; failures: InfoFetchFailure[]; answeredBy: InfoFetchProvider | null }> {
  const { typeId, providers, entity, entityKey, invokeInfoFetch, pluginNames, onProgress } = opts;
  const allProviders = opts.allProviders ?? providers;
  const cacheErrors = opts.cacheErrors ?? true;
  let usedIntegerId = providers[0]?.[1] ?? 0;
  let usedPluginId: string | null = providers[0]?.[0] ?? null;
  const steps: FetchProgressEntry[] = [];
  const failures: InfoFetchFailure[] = [];
  try {
    let result: InfoFetchResult = { status: "error" };
    // The first provisional ok (plain lyrics) seen, held while the walk looks
    // on for a better answer; used only when none turns up.
    let fallback: { result: InfoFetchResult; integerId: number; pluginId: string } | null = null;

    for (const [pluginId, integerId] of providers) {
      const step: FetchProgressEntry = {
        provider: pluginNames?.get(pluginId) ?? pluginId,
        status: "fetching",
      };
      steps.push(step);
      onProgress?.(steps);

      try {
        result = await invokeInfoFetch(pluginId, typeId, entity, (url) => {
          step.url = url;
          onProgress?.(steps);
        });
      } catch (e) {
        console.error(`Info provider "${pluginId}" failed for "${typeId}" (${entityKey}):`, e);
        result = { status: "error", message: e instanceof Error ? e.message : String(e) };
      }
      usedIntegerId = integerId;
      usedPluginId = pluginId;
      step.status = result.status === "ok" ? "ok" : result.status === "not_found" ? "not_found" : "error";
      if (result.status === "error") {
        const message = typeof result.message === "string" && result.message.trim() ? result.message.trim() : undefined;
        step.message = message;
        failures.push({ providerId: pluginId, name: step.provider, message });
      }
      onProgress?.(steps);
      if (result.status === "ok") {
        if (!isProvisionalAnswer(typeId, result.value)) break;
        fallback ??= { result, integerId, pluginId };
      }
    }
    // No better answer further down: the first provisional one stands, which
    // keeps the user's provider priority among equals.
    if (fallback && (result.status !== "ok" || isProvisionalAnswer(typeId, result.value))) {
      result = fallback.result;
      usedIntegerId = fallback.integerId;
      usedPluginId = fallback.pluginId;
    }

    if (result.status === "error" && !cacheErrors) {
      return { result, usedIntegerId, failures, answeredBy: null };
    }

    await invoke("info_upsert_value", {
      informationTypeId: usedIntegerId,
      entityKey,
      value: result.status === "ok" ? JSON.stringify(result.value) : "{}",
      status: result.status,
    });
    // Lyrics a provider came back with → `lyrics:changed` (origin
    // "provider"). Every chain walk goes through here: the detail pages, Now
    // Playing, the control API and a plugin's informationTypes.fetch.
    if (typeId === "lyrics" && result.status === "ok") {
      announceLyrics(entity, result.value, "provider", { provider: usedPluginId });
    }

    // Clean up stale cached values from other providers for this type_id
    for (const [, integerId] of allProviders) {
      if (integerId !== usedIntegerId) {
        await invoke("info_delete_value", {
          informationTypeId: integerId,
          entityKey,
        }).catch(() => {}); // eslint-disable-line no-restricted-syntax -- Fire-and-forget: dropping a stale cache row; the fetched value above is the real work
      }
    }

    // Who answered, on an `ok` — not always the last one asked: a held
    // provisional answer (plain lyrics) can outlive later providers.
    const answeredBy = result.status === "ok" && usedPluginId
      ? { providerId: usedPluginId, name: pluginNames?.get(usedPluginId) ?? usedPluginId }
      : null;
    return { result, usedIntegerId, failures, answeredBy };
  } catch (e) {
    console.error(`Info fetch chain for "${typeId}" (${entityKey}) failed:`, e);
    if (cacheErrors) await invoke("info_upsert_value", {
      informationTypeId: usedIntegerId,
      entityKey,
      value: "{}",
      status: "error",
    }).catch(() => {}); // eslint-disable-line no-restricted-syntax -- Fire-and-forget: recording an error status; the error is already logged above
    return { result: { status: "error", message: e instanceof Error ? e.message : String(e) }, usedIntegerId, failures, answeredBy: null };
  }
}

// ---------------------------------------------------------------------------
// One info type for one entity, cache-first — the operation behind the control
// API's `info.fetch` AND a plugin's `api.informationTypes.fetch`. Both callers
// must get the answer the detail page would render, so the type lookup, the
// fresh-cache serve, the provider pinning and the chain walk live here.
// ---------------------------------------------------------------------------

// Info-type rows as the backend returns them (same tuples useInformationTypes reads):
// [type_id, name, display_kind, ttl, sort_order, providers: [plugin_id, integer_id][], description]
export type InfoTypeRow = [string, string, string, number, number, Array<[string, number]>, string];
// [integer_id, type_id, value, status, fetched_at]
export type InfoValueRow = [number, string, string, string, number];

/** A request the caller got wrong (unknown type, pinned plugin that isn't a
 *  provider, …) — as opposed to a provider failing, which is reported as a
 *  `status: "error"` outcome and never thrown. Callers surface the message
 *  verbatim (a 400 body, a plugin promise rejection). */
export class InfoFetchRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InfoFetchRequestError";
  }
}

export interface FetchInfoValueOpts {
  typeId: string;
  entity: InfoEntity;
  /** Pin the fetch to ONE plugin's provider instead of walking the user-ordered
   *  chain. A pinned fetch also bypasses the fresh-cache serve — the cached
   *  value may have come from a different provider, and pinning means "I want
   *  THIS plugin's answer". */
  pluginId?: string;
  /** Re-run the chain even when the cache is fresh. */
  force?: boolean;
  invokeInfoFetch: InvokeInfoFetch;
  pluginNames?: Map<string, string>;
  /** See `FetchChainOpts.cacheErrors`. Default `true`. */
  cacheErrors?: boolean;
}

export interface FetchInfoValueOutcome {
  typeId: string;
  /** The type's display name (e.g. "Review"). */
  name: string;
  displayKind: string;
  status: "ok" | "not_found" | "error";
  /** A fresh cache row, or a chain walk this call ran. */
  source: "cache" | "fetch";
  value: unknown;
  /** Providers this call's walk asked that failed, with their reasons (a
   *  cache serve asked nobody: empty). Present on any status — an `ok` from
   *  a later provider can follow an earlier one's failure. */
  failures: InfoFetchFailure[];
  /** The provider whose value this is, when this call's walk found one
   *  (null for a cache serve or no answer). */
  answeredBy: InfoFetchProvider | null;
}

function parseStoredValue(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return null; }
}

/** Best-effort library id for an entity built from metadata — some plugin
 *  handlers key on `entity.id`; 0 = not in library, which every provider
 *  already tolerates (restored queues fetch that way). Never throws. */
export async function resolveInfoEntityId(entity: Omit<InfoEntity, "id">): Promise<number> {
  const { kind, name, artistName, albumTitle } = entity;
  try {
    if (kind === "track") return (await findTrackRow(name, artistName, albumTitle))?.id ?? 0;
    if (kind === "artist") {
      return (await invoke<{ id: number } | null>("find_artist_by_name", { name }))?.id ?? 0;
    }
    if (kind === "album") {
      return (await invoke<{ id: number } | null>("find_album_by_name", {
        title: name, artistName: artistName ?? null,
      }))?.id ?? 0;
    }
    return (await invoke<{ id: number } | null>("find_tag_by_name", { name }))?.id ?? 0;
  } catch (e) {
    console.error("Info entity id lookup failed:", e);
    return 0;
  }
}

function findTrackRow(
  title: string, artistName: string | undefined, albumTitle: string | undefined,
): Promise<{ id: number; duration_secs: number | null } | null> {
  return invoke<{ id: number; duration_secs: number | null } | null>("find_track_by_metadata", {
    title, artistName: artistName ?? null, albumName: albumTitle ?? null,
  });
}

/** The song the player is on, for `resolveInfoEntityFacts`. */
export interface PlayingSong {
  track: { title: string; artist_name?: string | null; duration_secs?: number | null } | null;
  /** What the player measured; 0 / null while it hasn't yet. */
  durationSecs: number | null;
}

function positiveSecs(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
}

/**
 * The library id and, for a track, the length an entity built from metadata
 * should carry — for callers that name a song by title and artist alone (the
 * control API, a plugin's `api.informationTypes.fetch`). The length is what
 * tells one recording from another cut of the same song (LRCLIB matches on
 * it, so studio lyrics aren't timed against a live take), so it is filled in
 * wherever the app knows it — first known wins:
 *
 *  1. the caller's own `durationSecs`;
 *  2. the player's, when this is the song playing — what is decoding, then
 *     the entry's own length;
 *  3. the library row's.
 *
 * Unknown stays absent. Never throws: a failed lookup is id 0, no length.
 */
export async function resolveInfoEntityFacts(
  entity: Omit<InfoEntity, "id"> & { id?: number },
  playing?: PlayingSong,
): Promise<{ id: number; durationSecs?: number }> {
  const knownId = typeof entity.id === "number" && entity.id > 0 ? entity.id : 0;
  if (entity.kind !== "track") {
    return { id: knownId || await resolveInfoEntityId(entity) };
  }
  let durationSecs = positiveSecs(entity.durationSecs);
  const current = playing?.track;
  if (durationSecs == null && current
    && sameCueSong({ title: current.title, artistName: current.artist_name }, { title: entity.name, artistName: entity.artistName })) {
    durationSecs = positiveSecs(playing?.durationSecs) ?? positiveSecs(current.duration_secs);
  }
  if (knownId && durationSecs != null) return { id: knownId, durationSecs };
  let row: { id: number; duration_secs: number | null } | null = null;
  try {
    row = await findTrackRow(entity.name, entity.artistName, entity.albumTitle);
  } catch (e) {
    console.error("Info entity lookup failed:", e);
  }
  return {
    id: knownId || row?.id || 0,
    durationSecs: durationSecs ?? positiveSecs(row?.duration_secs),
  };
}

/**
 * Put a value in the cache for one entity by hand — the lyrics editor, and a
 * plugin's `api.lyrics.save` (e.g. importing shared synced lyrics). It replaces
 * whatever any provider had cached for that type, and every open view re-reads.
 *
 * The row it lands under matters for how long it lasts: a `core:` (local-file)
 * row is re-probed daily (see cacheTtlForRow), which would wipe a hand-saved
 * value overnight. So it reuses the entity's current row when that's a web
 * provider's, else the first web provider in the chain — and only falls back
 * to a core row when the type has nothing else.
 *
 * `provider` names the row outright. The lyrics editor passes the local-lyrics
 * row after saving an edit into the track's own file: the value then *is* the
 * file's, and its daily re-probe reads back what was just written.
 */
export async function saveInfoValue(opts: { typeId: string; entity: InfoEntity; value: unknown; provider?: string }): Promise<void> {
  const { typeId, entity, value, provider } = opts;
  const entityKey = buildEntityKey(entity);
  const types = await invoke<InfoTypeRow[]>("info_get_types_for_entity", { entity: entity.kind });
  const row = types.find(([id]) => id === typeId);
  if (!row || row[5].length === 0) {
    throw new InfoFetchRequestError(`no providers registered for "${typeId}" — is a ${typeId} plugin enabled?`);
  }
  const providers = row[5];
  const isCore = (id: number) => providers.some(([pid, pidId]) => pidId === id && pid.startsWith("core:"));
  const cached = await invoke<InfoValueRow[]>("info_get_values_for_entity", { entityKey });
  const current = cached.find(([, id]) => id === typeId)?.[0];
  const named = provider !== undefined ? providers.find(([pid]) => pid === provider) : undefined;
  if (provider !== undefined && !named) {
    throw new InfoFetchRequestError(`"${provider}" is not a provider of "${typeId}"`);
  }
  const target = named
    ? named[1]
    : current !== undefined && !isCore(current)
      ? current
      : (providers.find(([pid]) => !pid.startsWith("core:")) ?? providers[0])[1];
  await invoke("info_upsert_value", { informationTypeId: target, entityKey, value: JSON.stringify(value), status: "ok" });
  for (const [, integerId] of providers) {
    if (integerId !== target) {
      await invoke("info_delete_value", { informationTypeId: integerId, entityKey }).catch(() => {}); // eslint-disable-line no-restricted-syntax -- Fire-and-forget: dropping a stale cache row; the saved value above is the real work
    }
  }
  emitInfoValueChanged(entityKey, typeId);
}

/**
 * `api.informationTypes.setSectionData`'s arguments, checked, as
 * `saveOwnInfoValue` takes them. The value lands under the exact page key
 * (`buildEntityKey`), so the entity is kept exactly as the plugin was given it
 * — a trimmed name or a non-string artist writes a row no page reads. A
 * missing artist is fine: an unknown-artist track's page has none.
 */
export function sectionDataRequest(typeId: unknown, entity: unknown, data: unknown): { typeId: string; entity: InfoEntity; value: unknown } {
  const fail = (why: string): never => { throw new Error(`informationTypes.setSectionData: ${why}`); };
  if (typeof typeId !== "string" || !typeId) fail("typeId is required");
  const e = (entity && typeof entity === "object" ? entity : {}) as Record<string, unknown>;
  const kind = e.kind;
  if (kind !== "artist" && kind !== "album" && kind !== "track" && kind !== "tag") fail("entity needs a kind (artist, album, track or tag)");
  if (typeof e.name !== "string" || !e.name.trim()) fail("entity needs a name");
  for (const field of ["artistName", "albumTitle"] as const) {
    if (e[field] != null && typeof e[field] !== "string") {
      fail(`entity.${field} must be a string — pass the entity onFetch or the action payload gave you`);
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) fail("data must be an object (what onFetch returns as value)");
  const target: InfoEntity = { kind: kind as InfoEntity["kind"], name: e.name as string, id: typeof e.id === "number" ? e.id : 0 };
  if (e.artistName) target.artistName = e.artistName as string;
  if (e.albumTitle) target.albumTitle = e.albumTitle as string;
  return { typeId: typeId as string, entity: target, value: data };
}

/**
 * A plugin replacing the value one of its OWN information types shows for an
 * entity (`api.informationTypes.setSectionData`): an interactive tab after a
 * like or a post, with no refetch. Written under that plugin's row only —
 * unlike `saveInfoValue`, nothing another provider cached is touched — and
 * announced, so every open view re-reads it.
 */
export async function saveOwnInfoValue(opts: { pluginId: string; typeId: string; entity: InfoEntity; value: unknown }): Promise<void> {
  const { pluginId, typeId, entity, value } = opts;
  const entityKey = buildEntityKey(entity);
  const types = await invoke<InfoTypeRow[]>("info_get_types_for_entity", { entity: entity.kind });
  const row = types.find(([id]) => id === typeId);
  // A plugin offering several providers of this type writes under the first
  // of them in the user's order (rows are priority-sorted).
  const own = row?.[5].find(([pid]) => parseProviderKey(pid).pluginId === pluginId);
  if (!own) {
    throw new InfoFetchRequestError(`"${typeId}" is not one of this plugin's information types for ${entity.kind} entities`);
  }
  await invoke("info_upsert_value", { informationTypeId: own[1], entityKey, value: JSON.stringify(value), status: "ok" });
  emitInfoValueChanged(entityKey, typeId);
}

/**
 * Get one info type's value for one entity: a fresh cache row is served as-is
 * (unless `force` / `pluginId`), anything else walks the SAME provider chain
 * the detail pages run (`fetchInfoThroughChain`), so the result lands in the
 * shared cache and the page renders it for free afterwards.
 *
 * Throws `InfoFetchRequestError` only for a malformed request; a provider
 * failure comes back as `status: "error"`.
 */
export async function fetchInfoValue(opts: FetchInfoValueOpts): Promise<FetchInfoValueOutcome> {
  const { typeId, entity, pluginId: targetPlugin, force, invokeInfoFetch, pluginNames, cacheErrors = true } = opts;
  const entityKey = buildEntityKey(entity);
  const types = await invoke<InfoTypeRow[]>("info_get_types_for_entity", { entity: entity.kind });
  const row = types.find(([id]) => id === typeId);
  if (!row) {
    throw new InfoFetchRequestError(
      `type "${typeId}" is not registered for ${entity.kind} entities (available: ${types.map((t) => t[0]).join(", ") || "none"})`,
    );
  }
  const [, name, displayKind, ttl, , providers] = row;

  // A pin names a provider key, a plugin (all its providers, in order) or a
  // bare provider id — see matchesProviderRef.
  const chain = targetPlugin ? providers.filter(([pid]) => matchesProviderRef(pid, targetPlugin)) : providers;
  if (targetPlugin && chain.length === 0) {
    throw new InfoFetchRequestError(
      `plugin "${targetPlugin}" is not a provider of "${typeId}" (providers: ${providers.map((p) => p[0]).join(", ") || "none"})`,
    );
  }

  if (!targetPlugin && !force) {
    const cached = await invoke<InfoValueRow[]>("info_get_values_for_entity", { entityKey });
    const c = cached.find(([, id]) => id === typeId);
    const now = Math.floor(Date.now() / 1000);
    // Local (`core:`) rows and misses on a type with a local provider expire
    // daily — the answer can change on disk. See cacheTtlForRow.
    if (c && decideCacheAction(c[3], c[4], cacheTtlForRow(providers, c[0], c[3], ttl, typeId, c[2]), now) === "render") {
      return { typeId, name, displayKind, status: "ok", source: "cache", value: parseStoredValue(c[2]), failures: [], answeredBy: null };
    }
  }
  if (chain.length === 0) {
    throw new InfoFetchRequestError(`no providers registered for "${typeId}" — is the plugin enabled?`);
  }
  const { result, failures, answeredBy } = await fetchInfoThroughChain({
    typeId, providers: chain, allProviders: providers, entity, entityKey, invokeInfoFetch, pluginNames, cacheErrors,
  });
  // A plugin or the control API changed what this entity shows — tell any open
  // detail page / Now Playing view, which otherwise re-reads only when its
  // entity changes. (The pages' own walks don't announce: they render what
  // they fetched themselves.) A failure kept out of the cache changed nothing.
  if (cacheErrors || result.status !== "error") emitInfoValueChanged(entityKey, typeId);
  return {
    typeId,
    name,
    displayKind,
    status: result.status,
    source: "fetch",
    value: result.status === "ok" ? result.value : null,
    failures,
    answeredBy,
  };
}
