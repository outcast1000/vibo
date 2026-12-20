// Follows a release's GitHub Actions run (.github/workflows/release.yml) until
// it ends, then checks the release itself: published, with both installers and
// the updater's files. Used by `scripts/bump.mjs --watch`, and on its own by
// `npm run release:watch` (scripts/watch-release.mjs) to pick a watch back up.
// Ported from viboplr-mobile's scripts/lib/watchRelease.mjs @ 4004ce8.
//
// It polls `gh` (no webhook): every POLL_MS it reads the run's jobs and prints
// only what changed (a job starting, finishing, or moving to a new step).

import { execFileSync } from "child_process";

export const WORKFLOW = "release.yml";
const POLL_MS = 15_000;
/** How long the run may take to show up after the tag is pushed. */
const APPEAR_MS = 3 * 60_000;
/** The longest a run is followed; it carries on on GitHub after that. */
const TIMEOUT_MS = 90 * 60_000;
/** One `gh` call may take this long. The calls are synchronous, so a stalled
 *  one would otherwise block every other limit here. */
const GH_CALL_MS = 60_000;
/** Give up once `gh` has kept failing this long AND this many times in a row.
 *  Time alone isn't enough: a laptop that slept between two failed calls would
 *  look like an outage that long. */
const GH_OUTAGE_MS = 10 * 60_000;
const MIN_GH_FAILURES = 5;

/** The process exit code for each outcome. `stopped` means the outcome isn't
 *  known (the run may well be fine), so it must not read as a failed release. */
export const EXIT_CODES = { released: 0, failed: 1, stopped: 2 };

/** What the in-app updater looks itself up by in latest.json. */
const UPDATER_PLATFORMS = ["darwin-aarch64", "windows-x86_64"];

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

function gh(args, cwd) {
  return execFileSync("gh", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GH_CALL_MS,
    killSignal: "SIGKILL",
  }).trim();
}

const ghError = (e) => (e.stderr || e.message || String(e)).toString().trim();

/** `gh run list` rows → the run for this tag (newest first), if any. */
export function findRun(runs, tag, sha) {
  return runs.find((r) => r.headBranch === tag && (!sha || r.headSha === sha)) ?? null;
}

/** One job's state as a short line, e.g. `build: running "Build the APK"`. */
export function jobLine(job) {
  if (job.status === "completed") {
    const mark = job.conclusion === "success" ? "✓" : job.conclusion === "skipped" ? "–" : "✗";
    return `${mark} ${job.name}: ${job.conclusion || "completed"}`;
  }
  if (job.status === "in_progress") {
    const step = (job.steps ?? []).find((s) => s.status === "in_progress");
    return `… ${job.name}: running${step ? ` "${step.name}"` : ""}`;
  }
  return `· ${job.name}: ${job.status}`;
}

/** The lines that changed since `prev` (job name → line). Updates `prev`. */
export function changedLines(prev, jobs) {
  const out = [];
  for (const job of jobs) {
    const line = jobLine(job);
    if (prev.get(job.name) !== line) {
      prev.set(job.name, line);
      out.push(line);
    }
  }
  return out;
}

/** The failed jobs and their failed steps, for the closing report. */
export function failures(jobs) {
  return jobs
    .filter((j) => j.status === "completed" && j.conclusion !== "success" && j.conclusion !== "skipped")
    .map((j) => {
      const steps = (j.steps ?? []).filter((s) => s.conclusion === "failure").map((s) => `"${s.name}"`);
      return `${j.name}${steps.length ? ` (${steps.join(", ")})` : ""}: ${j.conclusion}`;
    });
}

/**
 * What a release of `tag` must carry that `names` (its assets) doesn't: an
 * installer per platform, and what the in-app updater reads. Beta.7 went out
 * macOS-only, which is the failure this names.
 */
export function missingAssets(tag, names) {
  const v = tag.replace(/^v/, "");
  return [
    `Viboplr_${v}_aarch64.dmg`,
    "Viboplr_aarch64.app.tar.gz",
    "Viboplr_aarch64.app.tar.gz.sig",
    `Viboplr_${v}_x64-setup.exe`,
    `Viboplr_${v}_x64-setup.exe.sig`,
    "latest.json",
  ].filter((n) => !names.includes(n));
}

/**
 * What is wrong with the updater's manifest for `tag`, as short lines. Both
 * platform builds write their entry into the one latest.json, so it can exist
 * and still lack a platform, which then never hears of the update.
 */
export function manifestProblems(tag, manifest) {
  const problems = [];
  const v = tag.replace(/^v/, "");
  const found = String(manifest?.version ?? "").replace(/^v/, "");
  if (found !== v) problems.push(`is for version ${found || "(none)"}, not ${v}`);
  for (const platform of UPDATER_PLATFORMS) {
    const entry = manifest?.platforms?.[platform];
    if (!entry) problems.push(`has no ${platform} entry`);
    else if (!entry.signature) problems.push(`has no signature for ${platform}`);
    else if (!entry.url?.includes(`/download/${tag}/`)) problems.push(`points ${platform} outside this release (${entry.url || "no url"})`);
  }
  return problems;
}

const duration = (ms) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
};

/**
 * Follow the release run for `tag` (pushed at `sha`) and the release after it.
 * Resolves with the outcome, a key of EXIT_CODES, the reason printed:
 * - `released`: the run succeeded and the release is published, complete
 * - `failed`: the run failed, or the release it made is incomplete
 * - `stopped`: watching ended before the outcome was known
 * `deps` is for tests.
 */
export async function watchRelease({ tag, sha, cwd }, deps = {}) {
  const { runGh = gh, sleep = sleepMs, now = Date.now } = deps;
  const started = now();
  const elapsed = () => duration(now() - started);
  const resume = `npm run release:watch -- ${tag}`;

  let ghFailures = 0;
  let failingSince = 0;
  /** One `gh` call put through `parse`; null when it failed and is worth another try. */
  const attempt = (args, parse) => {
    try {
      const out = parse(runGh(args, cwd));
      ghFailures = 0;
      return out;
    } catch (e) {
      if (ghFailures === 0) failingSince = now();
      ghFailures += 1;
      console.error(`  ⚠ gh ${args[0]} ${args[1]} failed (${ghFailures} in a row): ${ghError(e)}`);
      if (ghFailures >= MIN_GH_FAILURES && now() - failingSince >= GH_OUTAGE_MS) {
        throw new Error(`gh kept failing for ${duration(now() - failingSince)}: ${ghError(e)}`, { cause: e });
      }
      return null;
    }
  };
  /** The same call, repeated until it answers. */
  const insist = async (args, parse) => {
    for (;;) {
      const out = attempt(args, parse);
      if (out !== null) return out;
      await sleep(POLL_MS);
    }
  };
  const stopped = (reason, url) => {
    console.error(`\n✗ Stopped watching: ${reason}`);
    console.error("  This doesn't mean the release failed; the run goes on without the watcher.");
    if (url) console.error(`  ${url}`);
    console.error(`  Watch again: ${resume}`);
    return "stopped";
  };

  console.log(`\nWatching the release run for ${tag} (every ${POLL_MS / 1000} s; Ctrl-C stops watching, not the release).`);
  console.log(`To pick it up again: ${resume}\n`);

  let run = null;
  try {
    // 1. Wait for the run the tag push started.
    for (;;) {
      const runs = attempt(
        ["run", "list", "--workflow", WORKFLOW, "--branch", tag, "--limit", "20", "--json", "databaseId,headBranch,headSha,url,status"],
        JSON.parse,
      );
      if (runs) {
        run = findRun(runs, tag, sha);
        if (run) break;
        // Only an answer without the run counts: an outage has its own limit.
        if (now() - started > APPEAR_MS) {
          return stopped(`no ${WORKFLOW} run for ${tag} appeared within ${APPEAR_MS / 60_000} minutes. Check the Actions tab.`);
        }
      }
      await sleep(POLL_MS / 3);
    }
    console.log(`  Run: ${run.url}\n`);

    // 2. Follow its jobs until it ends.
    const prev = new Map();
    let view = null;
    for (;;) {
      view = attempt(["run", "view", String(run.databaseId), "--json", "status,conclusion,jobs"], JSON.parse);
      if (view) {
        for (const line of changedLines(prev, view.jobs ?? [])) console.log(`  [${elapsed()}] ${line}`);
        if (view.status === "completed") break;
      }
      if (now() - started > TIMEOUT_MS) {
        return stopped(`the run hasn't ended after ${TIMEOUT_MS / 60_000} minutes.`, run.url);
      }
      await sleep(POLL_MS);
    }

    if (view.conclusion !== "success") {
      console.error(`\n✗ The release run ended "${view.conclusion}" after ${elapsed()}.`);
      for (const f of failures(view.jobs ?? [])) console.error(`  ${f}`);
      // deploy-site runs after publish, so a failed run can still have released.
      const published = (view.jobs ?? []).some((j) => j.name === "publish" && j.conclusion === "success");
      console.error(published
        ? `  ${tag} itself was published; what failed came after it.`
        : `  ${tag} was not published by this run.`);
      console.error(`  Logs: gh run view ${run.databaseId} --log-failed`);
      console.error(`  ${run.url}`);
      return "failed";
    }

    // 3. The run passed: is the release out, with its files?
    const release = await insist(["release", "view", tag, "--json", "isDraft,isPrerelease,url,assets"], JSON.parse);
    if (release.isDraft) {
      console.error(`\n✗ The run passed, but ${tag} is still a draft: ${release.url}`);
      return "failed";
    }
    const missing = missingAssets(tag, (release.assets ?? []).map((a) => a.name));
    if (missing.length > 0) {
      console.error(`\n✗ ${tag} is published, but is missing ${missing.join(", ")}: ${release.url}`);
      return "failed";
    }
    const manifest = await insist(["release", "download", tag, "--pattern", "latest.json", "--output", "-"], JSON.parse);
    const problems = manifestProblems(tag, manifest);
    if (problems.length > 0) {
      console.error(`\n✗ ${tag} is published, but the in-app updater won't work everywhere. latest.json:`);
      for (const p of problems) console.error(`  ${p}`);
      console.error(`  ${release.url}`);
      return "failed";
    }
    console.log(`\n✓ ${tag} is published${release.isPrerelease ? " as a prerelease (beta channel)" : ""} after ${elapsed()}, with both installers and an updater manifest covering both platforms.`);
    console.log(`  ${release.url}`);
    return "released";
  } catch (e) {
    return stopped(e.message, run?.url);
  }
}
