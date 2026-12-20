#!/usr/bin/env node

// Usage: npm run release:watch -- [tag]      (default: package.json's version)
//
// Follows the GitHub run of a tag that is already pushed, like
// `npm run bump -- --autocommit --watch` does after pushing one. For picking a
// watch back up: it reads only, where re-running bump would push the next
// version and cancel the running build (release.yml's concurrency group).
//
// Exit codes: 0 released, 1 failed or incomplete, 2 stopped watching before
// the outcome was known.

import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import { EXIT_CODES, watchRelease } from "./lib/watchRelease.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const given = process.argv[2] ?? JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version;
const tag = given.startsWith("v") ? given : `v${given}`;
if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(tag)) {
  console.error(`Invalid tag "${given}" — expected e.g. v1.0.128 or v1.0.128-beta.1`);
  process.exit(EXIT_CODES.failed);
}

let sha;
try {
  sha = execFileSync("git", ["rev-parse", "--verify", `${tag}^{commit}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
} catch {
  console.error(`⚠ ${tag} isn't a tag in this checkout; following the newest run GitHub has for it.`);
}

process.exit(EXIT_CODES[await watchRelease({ tag, sha, cwd: root })]);
