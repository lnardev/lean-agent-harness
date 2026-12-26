"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { PKG_ROOT } = require("../bin/cli.js");
const { mergeHook } = require(path.join(PKG_ROOT, "guard", "claude", "merge-settings.js"));
const { tmpDir } = require("./tmp.js");

const ENTRY = { matcher: "Bash", hooks: [{ type: "command", command: "echo lah" }] };

/**
 * @param {string} settings the exact text of the user's settings.json
 * @returns {{ hookPath: string, settingsPath: string }} a hook definition and the settings file it merges into
 */
function arrange(settings) {
  const dir = tmpDir("lah-merge-");
  const hookPath = path.join(dir, "hook.json");
  const settingsPath = path.join(dir, "settings.json");
  fs.writeFileSync(hookPath, JSON.stringify({ event: "PreToolUse", entry: ENTRY }));
  fs.writeFileSync(settingsPath, settings);
  return { hookPath, settingsPath };
}

const UNEXPECTED_SHAPES = [
  ["a string", '{"model":"opus","hooks":"x"}'],
  ["a number", '{"hooks":7}'],
  ["an array", '{"hooks":[]}'],
  ["an event that holds an object", '{"hooks":{"PreToolUse":{"matcher":"Bash"}}}'],
  ["an event that holds a string", '{"hooks":{"PreToolUse":"echo mine"}}'],
];

for (const [label, settings] of UNEXPECTED_SHAPES) {
  test(`mergeHook refuses a settings.json whose hooks are ${label} and leaves it untouched`, () => {
    const { hookPath, settingsPath } = arrange(settings);

    assert.throws(() => mergeHook(hookPath, settingsPath), /has an unexpected "hooks" shape; fix it and run again/);

    assert.strictEqual(fs.readFileSync(settingsPath, "utf8"), settings);
    assert.deepStrictEqual(fs.readdirSync(path.dirname(settingsPath)).sort(), ["hook.json", "settings.json"], "no backup is made for a file that is not written");
  });
}

test("mergeHook treats hooks: null as no hooks, registers the entry and backs the old file up", () => {
  const { hookPath, settingsPath } = arrange('{"model":"opus","hooks":null}');

  assert.strictEqual(mergeHook(hookPath, settingsPath), true);

  assert.deepStrictEqual(JSON.parse(fs.readFileSync(settingsPath, "utf8")), { model: "opus", hooks: { PreToolUse: [ENTRY] } });
  assert.strictEqual(fs.readFileSync(`${settingsPath}.bak`, "utf8"), '{"model":"opus","hooks":null}');
});

const OURS = { type: "command", command: "echo lah" };

for (const [label, existing] of [
  ["a matcher the user chose", { matcher: "Edit", hooks: [OURS] }],
  ["no matcher", { hooks: [OURS] }],
  ["an old matcher shared with a hook of the user", { matcher: "Old", hooks: [OURS, { type: "command", command: "echo mine" }] }],
]) {
  test(`mergeHook leaves a registered entry with ${label} untouched`, () => {
    const settings = JSON.stringify({ hooks: { PreToolUse: [existing] } });
    const { hookPath, settingsPath } = arrange(settings);
    fs.writeFileSync(hookPath, JSON.stringify({ event: "PreToolUse", entry: ENTRY, replaces: ["Old"] }));

    assert.strictEqual(mergeHook(hookPath, settingsPath), false);
    assert.strictEqual(fs.readFileSync(settingsPath, "utf8"), settings);
  });
}
