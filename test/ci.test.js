"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { PKG_ROOT } = require("../bin/cli.js");

const WORKFLOW = path.join(PKG_ROOT, ".github", "workflows", "test.yml");

/** @returns {string[]} the lines of the test workflow */
function lines() {
  return fs.readFileSync(WORKFLOW, "utf8").split("\n");
}

/** @param {string} key a top-level key such as `on` @returns {string[]} the indented lines under it */
function block(key) {
  const all = lines();
  const start = all.findIndex((line) => line === `${key}:`);
  assert.notStrictEqual(start, -1, `${key}: must be a top-level key`);
  const body = [];
  for (const line of all.slice(start + 1)) {
    if (line !== "" && !line.startsWith(" ")) break;
    if (line !== "") body.push(line);
  }
  return body;
}

test("the workflow runs on pull requests and pushes to main only, never with secrets of the base repository", () => {
  const events = block("on").filter((line) => /^ {2}\S/.test(line)).map((line) => line.trim());

  assert.deepStrictEqual(events, ["pull_request:", "push:"]);
  assert.ok(block("on").some((line) => line.trim() === "branches: [main]"), "push is limited to main");
});

test("the token is read-only and no step can reach a secret or run an event value as code", () => {
  const permissionKeys = lines().filter((line) => /^\s*(permissions|contents|actions|checks|deployments|id-token|issues|packages|pages|pull-requests|security-events|statuses):/.test(line));

  assert.deepStrictEqual(permissionKeys.map((line) => line.trim()), ["permissions:", "contents: read"]);
  assert.deepStrictEqual(block("permissions"), ["  contents: read"]);
  assert.ok(!lines().some((line) => line.includes("secrets.")), "no secret is referenced");
  assert.ok(!lines().some((line) => /^\s*(- )?run:.*\$\{\{/.test(line)), "no expression is interpolated into a shell command");
});

test("the matrix is Linux and macOS with Node 24, one failure does not hide the other, and the only command is npm test", () => {
  const text = lines().map((line) => line.trim());

  assert.ok(text.includes("os: [ubuntu-latest, macos-latest]"));
  assert.ok(text.includes("fail-fast: false"));
  assert.ok(text.includes("node-version: 24"));
  assert.ok(text.includes("timeout-minutes: 15"));
  assert.deepStrictEqual(text.filter((line) => /^(- )?run:/.test(line)), ["- run: npm test"]);
});

test("every action is first-party, pinned to a full commit SHA with its release in a comment, and checkout keeps no credentials", () => {
  const uses = lines().filter((line) => /^\s*- uses:/.test(line)).map((line) => line.trim());

  assert.strictEqual(uses.length, 2);
  for (const line of uses) assert.match(line, /^- uses: actions\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  assert.ok(lines().some((line) => line.trim() === "persist-credentials: false"));
});

test("an older run of the same pull request is cancelled, a run on main never is", () => {
  const concurrency = block("concurrency").map((line) => line.trim());

  assert.deepStrictEqual(concurrency, ["group: test-${{ github.ref }}", "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"]);
});

test("the workflow stays out of the npm tarball", () => {
  const { files } = require("../package.json");

  assert.ok(!files.some((entry) => entry.startsWith(".github")));
});
