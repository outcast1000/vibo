import { describe, expect, it } from "vitest";
// @ts-expect-error — plain .mjs dev script, no type declarations
import { changedLines, failures, findRun, jobLine, missingAssets } from "../../scripts/lib/watchRelease.mjs";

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
