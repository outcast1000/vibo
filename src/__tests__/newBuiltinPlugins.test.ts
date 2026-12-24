import { describe, expect, it } from "vitest";
import { enableNewBuiltins, type BundledPluginFacts } from "../utils/newBuiltinPlugins";

const builtin = (id: string, extra: Partial<BundledPluginFacts> = {}): BundledPluginFacts => ({
  id,
  shadowsBuiltin: false,
  autoEnables: true,
  ...extra,
});

const bundle = [builtin("artwork"), builtin("lastfm"), builtin("lyrics"), builtin("live-radio")];

describe("enableNewBuiltins", () => {
  it("switches on a plugin the bundle gained after the profile was set up", () => {
    const out = enableNewBuiltins(["lyrics"], null, bundle);
    expect(out.added).toEqual(["live-radio"]);
    expect(out.enabled.sort()).toEqual(["live-radio", "lyrics"]);
    expect(out.seen).toEqual(["artwork", "lastfm", "live-radio", "lyrics"]);
  });

  it("keeps the user's choice for the built-ins the profile already knew", () => {
    // artwork and lastfm were switched off before tracking existed: they stay off.
    expect(enableNewBuiltins(["lyrics"], null, bundle).enabled).not.toContain("artwork");
  });

  it("switches a plugin on only once — turned off later, it stays off", () => {
    const first = enableNewBuiltins([], null, bundle);
    const disabled = first.enabled.filter((id) => id !== "live-radio");
    const again = enableNewBuiltins(disabled, first.seen, bundle);
    expect(again.added).toEqual([]);
    expect(again.enabled).not.toContain("live-radio");
  });

  it("leaves a user-installed copy that shadows the bundled one alone, but counts it as seen", () => {
    const out = enableNewBuiltins([], null, [builtin("live-radio", { shadowsBuiltin: true })]);
    expect(out.added).toEqual([]);
    expect(out.seen).toContain("live-radio");
  });

  it("skips plugins the first-launch rule would not switch on", () => {
    const out = enableNewBuiltins([], null, [builtin("exp", { autoEnables: false })]);
    expect(out.added).toEqual([]);
    expect(out.seen).toContain("exp");
  });

  it("reports nothing added when the plugin is already on", () => {
    const out = enableNewBuiltins(["live-radio"], null, bundle);
    expect(out.added).toEqual([]);
  });
});
