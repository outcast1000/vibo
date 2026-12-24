// Built-in plugins are switched on automatically on a profile's FIRST launch
// (usePlugins, when no enabledPlugins list is saved yet). A plugin that starts
// shipping in the bundle later (Live Radio, 2026-12-24) would then reach every
// existing profile switched off. This switches each newly bundled plugin on
// once per profile: the ids the profile has already seen are stored, and a
// built-in that is not among them is enabled, then remembered. A user who turns
// it off afterwards keeps it off.

export const SEEN_BUILTIN_PLUGINS_KEY = "seenBuiltinPlugins";

/** The built-ins every profile saved before SEEN_BUILTIN_PLUGINS_KEY existed
 *  already had, so their saved on/off choice is never overridden. Never add to
 *  this list: a new bundled plugin is meant to be switched on by the rule. */
export const BUILTINS_BEFORE_SEEN_TRACKING: readonly string[] = ["artwork", "lastfm", "lyrics"];

export interface BundledPluginFacts {
  id: string;
  /** A user copy hiding the bundled one: the user's own install, whose on/off
   *  is theirs — never switched on by this rule, but counted as seen. */
  shadowsBuiltin: boolean;
  /** Would the first-launch rule switch it on (autoEnable not false, not experimental)? */
  autoEnables: boolean;
}

export interface NewBuiltinsResult {
  enabled: string[];
  seen: string[];
  /** Ids switched on by this run. */
  added: string[];
}

/**
 * The enabled list after switching on the bundled plugins this profile hasn't
 * seen yet, and the seen list to store. `seen` null = never stored.
 */
export function enableNewBuiltins(
  enabled: readonly string[],
  seen: readonly string[] | null,
  bundled: readonly BundledPluginFacts[],
): NewBuiltinsResult {
  const known = new Set(seen ?? BUILTINS_BEFORE_SEEN_TRACKING);
  const on = new Set(enabled);
  const added: string[] = [];
  for (const p of bundled) {
    if (known.has(p.id)) continue;
    known.add(p.id);
    if (p.shadowsBuiltin || !p.autoEnables || on.has(p.id)) continue;
    on.add(p.id);
    added.push(p.id);
  }
  return { enabled: [...on], seen: [...known].sort(), added };
}
