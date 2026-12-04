"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { PKG_ROOT } = require("../bin/cli.js");

const WORKFLOW_PATH = path.join(PKG_ROOT, ".github", "workflows", "test.yml");
const NODE_MAJOR = require("../package.json").engines.node.match(/\d+/)[0];

/** @returns {string} */
function readWorkflow() {
  assert.ok(fs.existsSync(WORKFLOW_PATH), ".github/workflows/test.yml must exist");
  return fs.readFileSync(WORKFLOW_PATH, "utf8");
}

test("the CI workflow runs npm test on pull requests and pushes to main, on ubuntu and macOS", () => {
  const workflow = readWorkflow();
  assert.match(workflow, /^on:\s*\n\s+pull_request:/m, "pull_request trigger");
  assert.match(workflow, /push:\s*\n\s+branches:\s*\[main\]/, "push to main trigger");
  assert.match(workflow, /ubuntu-latest/);
  assert.match(workflow, /macos-latest/);
  assert.match(workflow, /run:\s*npm test\b/);
});

test("the CI workflow uses the Node major declared in package.json engines", () => {
  assert.match(readWorkflow(), new RegExp(`node-version:\\s*["']?${NODE_MAJOR}["']?\\s*$`, "m"));
});

test("the CI workflow is read-only and pins actions by major tag", () => {
  const workflow = readWorkflow();
  assert.match(workflow, /^permissions:\s*\n\s+contents:\s*read\s*$/m);
  assert.doesNotMatch(workflow, /:\s*write\b/, "no write permission");
  const uses = [...workflow.matchAll(/uses:\s*(\S+)/g)].map((found) => found[1]);
  assert.ok(uses.length > 0, "uses at least checkout");
  for (const action of uses) assert.match(action, /@v\d+$/, `${action} pinned by major tag`);
});
