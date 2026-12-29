// Bundled plugins maintained in their own repo (Last.fm) ship as a pinned copy
// of a release, files unchanged (scripts/sync-bundled-plugins.mjs). These
// checks are what make "never edit the copy" enforceable: a hand edit fails the
// lock hashes AND the signature, so a fix has to go through the plugin's repo.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// @ts-expect-error — plain .mjs dev script, no type declarations
import { BUNDLED_FILES, appMeetsMinVersion, checkBundledCopy, compareVersions, parseLatestTag, updateUrlFor } from "../../scripts/lib/bundledPlugins.mjs";
// @ts-expect-error — plain .mjs dev script, no type declarations
import { verifyDir } from "../../scripts/plugin-signing.mjs";

type LockEntry = { repo: string; asset: string; version: string; files: Record<string, string> };
const lock = JSON.parse(readFileSync(resolve(process.cwd(), "scripts/bundled-plugins.lock.json"), "utf8")) as {
  plugins: Record<string, LockEntry>;
};

describe.each(Object.entries(lock.plugins))("bundled plugin %s", (id, entry) => {
  const dir = resolve(process.cwd(), "src-tauri/plugins", id);

  it("is exactly the pinned release's files", () => {
    expect(checkBundledCopy(dir, entry)).toEqual([]);
  });

  it("carries a signature by the trusted plugin key", () => {
    expect(verifyDir(dir)).toBe(true);
  });

  // Asked of Git rather than of the files, so a missing `-text` line in
  // .gitattributes fails on Linux CI too: there the files are never converted,
  // while the Windows release build would ship them as CRLF (issue #162).
  it("is kept byte-exact by Git on a Windows checkout", () => {
    const paths = (BUNDLED_FILES as string[]).map((name) => `src-tauri/plugins/${id}/${name}`);
    const out = execFileSync("git", ["check-attr", "text", "--", ...paths], { encoding: "utf8" });
    expect(out.trim().split(/\r?\n/)).toEqual(paths.map((p) => `${p}: text: unset`));
  });

  it("declares the updateUrl that lets newer releases reach users", () => {
    const manifest = JSON.parse(readFileSync(resolve(dir, "manifest.json"), "utf8"));
    expect(manifest.updateUrl).toBe(updateUrlFor(entry));
  });
});

describe("bundled plugin helpers", () => {
  it("reads the version off a releases/latest redirect", () => {
    expect(parseLatestTag("https://github.com/outcast1000/viboplr-lastfm/releases/tag/v1.7.0")).toBe("1.7.0");
    expect(parseLatestTag("https://github.com/outcast1000/viboplr-lastfm/releases")).toBeNull();
    expect(parseLatestTag(null)).toBeNull();
  });

  it("orders versions numerically", () => {
    expect(compareVersions("1.7.0", "1.10.0")).toBe(-1);
    expect(compareVersions("1.7.0", "1.7.0")).toBe(0);
    expect(compareVersions("2.0.0", "1.9.9")).toBe(1);
  });

  it("checks minAppVersion by x.y.z only, like the host", () => {
    // The false "needs app 1.0.104" on PR #158: a beta main read as older.
    expect(appMeetsMinVersion("1.0.128-beta.14", "1.0.104")).toBe(true);
    expect(appMeetsMinVersion("1.0.104", "1.0.104")).toBe(true);
    expect(appMeetsMinVersion("1.0.104-beta.1", "1.0.104")).toBe(true);
    expect(appMeetsMinVersion("1.0.103", "1.0.104")).toBe(false);
    expect(appMeetsMinVersion("1.0.99-beta.3", "1.0.104")).toBe(false);
    expect(appMeetsMinVersion("1.1.0", "1.0.200")).toBe(true);
    expect(appMeetsMinVersion("v1.0.104", "1.0.104")).toBe(true);
  });
});
