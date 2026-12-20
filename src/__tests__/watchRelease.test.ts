import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error — plain .mjs dev script, no type declarations
import { changedLines, failures, findRun, jobLine, manifestProblems, missingAssets, watchRelease } from "../../scripts/lib/watchRelease.mjs";

describe("bump --watch", () => {
  it("finds the run of the pushed tag, at the pushed commit", () => {
    const runs = [
      { headBranch: "v0.4.5", headSha: "bbb", databaseId: 3 },
      { headBranch: "v0.4.5", headSha: "aaa", databaseId: 2 },
      { headBranch: "v0.4.4", headSha: "aaa", databaseId: 1 },
    ];
    expect(findRun(runs, "v0.4.5", "aaa")?.databaseId).toBe(2);
    expect(findRun(runs, "v0.4.6", "aaa")).toBeNull();
  });

  it("names the step a running job is on", () => {
    expect(jobLine({ name: "build", status: "in_progress", steps: [{ name: "Checkout", status: "completed" }, { name: "Build the APK", status: "in_progress" }] }))
      .toBe('… build: running "Build the APK"');
    expect(jobLine({ name: "test", status: "completed", conclusion: "success" })).toBe("✓ test: success");
    expect(jobLine({ name: "publish", status: "queued" })).toBe("· publish: queued");
  });

  it("prints a job only when its line changes", () => {
    const prev = new Map();
    const running = [{ name: "test", status: "in_progress", steps: [] }];
    expect(changedLines(prev, running)).toEqual(["… test: running"]);
    expect(changedLines(prev, running)).toEqual([]);
    expect(changedLines(prev, [{ name: "test", status: "completed", conclusion: "success" }])).toEqual(["✓ test: success"]);
  });

  it("reports the failed jobs and steps, not the skipped ones", () => {
    const jobs = [
      { name: "build", status: "completed", conclusion: "failure", steps: [{ name: "Build the APK", conclusion: "failure" }, { name: "Checkout", conclusion: "success" }] },
      { name: "publish", status: "completed", conclusion: "skipped" },
      { name: "test", status: "completed", conclusion: "success" },
    ];
    expect(failures(jobs)).toEqual(['build ("Build the APK"): failure']);
  });

  // The names v1.0.128-beta.3 was really published with.
  const published = [
    "latest.json",
    "Viboplr_1.0.128-beta.3_aarch64.dmg",
    "Viboplr_1.0.128-beta.3_x64-setup.exe",
    "Viboplr_1.0.128-beta.3_x64-setup.exe.sig",
    "Viboplr_aarch64.app.tar.gz",
    "Viboplr_aarch64.app.tar.gz.sig",
  ];

  it("accepts a complete release", () => {
    expect(missingAssets("v1.0.128-beta.3", published)).toEqual([]);
  });

  it("names what a one-platform release lacks", () => {
    expect(missingAssets("v1.0.128-beta.3", published.filter((n) => !n.includes("x64"))))
      .toEqual(["Viboplr_1.0.128-beta.3_x64-setup.exe", "Viboplr_1.0.128-beta.3_x64-setup.exe.sig"]);
  });

  it("doesn't take another version's installers for this one's", () => {
    expect(missingAssets("v1.0.128", published)).toContain("Viboplr_1.0.128_aarch64.dmg");
  });
});

const TAG = "v1.0.128-beta.3";
const entry = (file: string) => ({ signature: "sig", url: `https://github.com/o/r/releases/download/${TAG}/${file}` });
const goodManifest = {
  version: "1.0.128-beta.3",
  platforms: { "darwin-aarch64": entry("Viboplr_aarch64.app.tar.gz"), "windows-x86_64": entry("setup.exe") },
};

describe("manifestProblems", () => {
  it("accepts a manifest covering both platforms", () => {
    expect(manifestProblems(TAG, goodManifest)).toEqual([]);
  });

  it("names a platform the other build's upload dropped", () => {
    const platforms = { "darwin-aarch64": goodManifest.platforms["darwin-aarch64"] };
    expect(manifestProblems(TAG, { ...goodManifest, platforms })).toEqual(["has no windows-x86_64 entry"]);
  });

  it("rejects another version, a missing signature and a url outside the release", () => {
    expect(manifestProblems(TAG, {
      version: "1.0.127",
      platforms: {
        "darwin-aarch64": { ...entry("a"), signature: "" },
        "windows-x86_64": { signature: "sig", url: "https://github.com/o/r/releases/download/untagged-1/a" },
      },
    })).toHaveLength(3);
  });
});

describe("watchRelease", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  /** Runs the watch on a fake clock; `fail(call, time)` makes a `gh` call throw. */
  function watch({ fail = () => false, conclusion = "success", manifest = goodManifest as unknown, runs = true }: {
    fail?: (call: string, time: number) => boolean; conclusion?: string; manifest?: unknown; runs?: boolean;
  } = {}) {
    let time = 0;
    return watchRelease({ tag: TAG, sha: "aaa", cwd: "." }, {
      now: () => time,
      sleep: async (ms: number) => { time += ms; },
      runGh: (args: string[]) => {
        const call = `${args[0]} ${args[1]}`;
        if (fail(call, time)) throw new Error("HTTP 502");
        if (call === "run list") return JSON.stringify(runs ? [{ headBranch: TAG, headSha: "aaa", databaseId: 1, url: "u" }] : []);
        // The build takes 20 minutes.
        if (call === "run view") return JSON.stringify(time < 20 * 60_000 ? { status: "in_progress", jobs: [] } : { status: "completed", conclusion, jobs: [] });
        if (call === "release view") return JSON.stringify({ isDraft: false, isPrerelease: true, url: "u", assets: missingAssets(TAG, []).map((name: string) => ({ name })) });
        return JSON.stringify(manifest);
      },
    });
  }

  it("reports a complete release", async () => {
    expect(await watch()).toBe("released");
  });

  it("retries the closing checks", async () => {
    const failed = new Set<string>();
    const once = (call: string) => call.startsWith("release") && !failed.has(call) && !!failed.add(call);
    expect(await watch({ fail: once })).toBe("released");
    expect(failed.size).toBe(2);
  });

  it("rides out an outage of a few minutes, in either phase", async () => {
    expect(await watch({ fail: (_c, t) => t < 5 * 60_000 })).toBe("released");
    expect(await watch({ fail: (_c, t) => t > 5 * 60_000 && t < 12 * 60_000 })).toBe("released");
  });

  it("tells a lost connection and a missing run apart from a failed release", async () => {
    expect(await watch({ fail: (_c, t) => t > 5 * 60_000 })).toBe("stopped");
    expect(await watch({ runs: false })).toBe("stopped");
    expect(await watch({ conclusion: "failure" })).toBe("failed");
  });

  it("fails a release whose updater manifest lacks a platform", async () => {
    expect(await watch({ manifest: { ...goodManifest, platforms: {} } })).toBe("failed");
  });
});
