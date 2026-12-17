"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const { tmpDir } = require("./tmp.js");

const CLI = path.join(__dirname, "..", "bin", "cli.js");
const SKILL = "---\nname: commit\ndescription: Commits.\ndisable-model-invocation: true\n---\n\n# commit\n\nmodel: body text stays\n";
const WITH_OPUS = "---\nname: commit\ndescription: Commits.\ndisable-model-invocation: true\nmodel: opus\n---\n\n# commit\n\nmodel: body text stays\n";

const DESTINATIONS = {
  claude: [".claude", "skills", "commit", "SKILL.md"],
  opencode: [".config", "opencode", "commands", "commit.md"],
  commandcode: [".commandcode", "skills", "commit", "SKILL.md"],
};

/** @returns {string} a fake home */
function newHome() {
  return tmpDir("lah-models-");
}

/** @param {string} home @param {string[]} parts @param {string} text @returns {string} the file path */
function put(home, parts, text) {
  const file = path.join(home, ...parts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

/** @param {string} home @param {string[]} args */
function models(home, ...args) {
  return spawnSync(process.execPath, [CLI, "models", ...args], {
    env: { ...process.env, LAH_FAKE_HOME: home },
    encoding: "utf8",
  });
}

/** @param {string} home */
function configFile(home) {
  return path.join(home, ".config", "lah", "models.json");
}

/** @param {string} home */
function config(home) {
  return JSON.parse(fs.readFileSync(configFile(home), "utf8"));
}

for (const [tool, parts] of Object.entries(DESTINATIONS)) {
  test(`set then unset changes only the model line of the ${tool} copy`, () => {
    const home = newHome();
    const file = put(home, parts, SKILL);

    const set = models(home, "set", "commit", "opus", "--tool", tool);
    assert.strictEqual(set.status, 0, set.stderr);
    assert.strictEqual(fs.readFileSync(file, "utf8"), WITH_OPUS);
    assert.deepStrictEqual(config(home), { [tool]: { commit: "opus" } });

    const unset = models(home, "unset", "commit", "--tool", tool);
    assert.strictEqual(unset.status, 0, unset.stderr);
    assert.strictEqual(fs.readFileSync(file, "utf8"), SKILL);
    assert.deepStrictEqual(config(home), {});
  });
}

test("without --tool the command acts on claude, and a second set replaces the line", () => {
  const home = newHome();
  const file = put(home, DESTINATIONS.claude, SKILL);
  models(home, "set", "commit", "haiku");
  const again = models(home, "set", "commit", "opus");
  assert.strictEqual(again.status, 0, again.stderr);
  assert.strictEqual(fs.readFileSync(file, "utf8"), WITH_OPUS);
  assert.deepStrictEqual(config(home), { claude: { commit: "opus" } });
});

test("list shows every stage of every tool and which use the session model", () => {
  const home = newHome();
  models(home, "set", "review-audit", "claude-opus-5-5");
  const { status, stdout } = models(home);
  assert.strictEqual(status, 0);
  const rows = stdout.split("\n").map((line) => line.trim().split(/\s{2,}/));
  for (const tool of Object.keys(DESTINATIONS)) {
    for (const stage of ["plan-flow", "orchestrate", "review-audit", "commit", "pull-request"]) {
      const expected = tool === "claude" && stage === "review-audit" ? "claude-opus-5-5" : "modelo de la sesión";
      assert.ok(rows.some((r) => r[0] === tool && r[1] === stage && r[2] === expected), `${tool} ${stage}: ${stdout}`);
    }
  }
});

test("accepts aliases, pinned ids and provider paths", () => {
  for (const model of ["opus", "sonnet[1m]", "claude-opus-5-5", "anthropic/claude-opus-5-5", "openai/gpt-5#high"]) {
    const home = newHome();
    const result = models(home, "set", "commit", model);
    assert.strictEqual(result.status, 0, `${model}: ${result.stderr}`);
    assert.strictEqual(config(home).claude.commit, model);
  }
});

test("a bad request exits 1 and writes nothing", () => {
  const cases = [
    ["set", "commit", "opus\nallowed-tools: Bash"],
    ["set", "commit", "two words"],
    ["set", "commit", "a".repeat(129)],
    ["set", "commit", "opus:"],
    ["set", "commit"],
    ["set", "deploy", "opus"],
    ["set", "__proto__", "opus"],
    ["set", "commit", "opus", "--tool", "vim"],
    ["set", "commit", "opus", "--tool"],
    ["set", "commit", "opus", "extra"],
    ["unset"],
    ["remove", "commit"],
  ];
  for (const args of cases) {
    const home = newHome();
    const file = put(home, DESTINATIONS.claude, SKILL);
    const result = models(home, ...args);
    assert.strictEqual(result.status, 1, JSON.stringify(args));
    assert.strictEqual(fs.existsSync(configFile(home)), false, JSON.stringify(args));
    assert.strictEqual(fs.readFileSync(file, "utf8"), SKILL);
  }
});

test("codex and pi are refused with the reason", () => {
  for (const tool of ["codex", "pi"]) {
    const result = models(newHome(), "set", "commit", "opus", "--tool", tool);
    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /no admite modelo por skill/);
  }
});

test("a corrupt models.json is reported and left as it was", () => {
  for (const broken of ["{not json", "[]", '{"claude":"opus"}', '{"claude":{"commit":5}}']) {
    const home = newHome();
    const file = put(home, [".config", "lah", "models.json"], broken);
    const result = models(home, "set", "commit", "opus");
    assert.strictEqual(result.status, 1, broken);
    assert.match(result.stderr, /models\.json/);
    assert.strictEqual(fs.readFileSync(file, "utf8"), broken);
  }
});

test("a stage that is not installed is saved and reported as pending", () => {
  const home = newHome();
  const result = models(home, "set", "commit", "opus");
  assert.strictEqual(result.status, 0, result.stderr);
  assert.match(result.stdout, /se aplicará al instalar/);
  assert.deepStrictEqual(config(home), { claude: { commit: "opus" } });
  assert.strictEqual(fs.existsSync(path.join(home, ".claude")), false);
});

test("CRLF line endings are kept", () => {
  const home = newHome();
  const file = put(home, DESTINATIONS.claude, SKILL.replace(/\n/g, "\r\n"));
  models(home, "set", "commit", "opus");
  assert.strictEqual(fs.readFileSync(file, "utf8"), WITH_OPUS.replace(/\n/g, "\r\n"));
});

for (const linked of ["file", "directory"]) {
  test(`a skill reached through a symlinked ${linked} is not written`, () => {
    const home = newHome();
    const outside = put(newHome(), ["commit", "SKILL.md"], SKILL);
    const skills = path.join(home, ".claude", "skills");
    if (linked === "file") {
      fs.mkdirSync(path.join(skills, "commit"), { recursive: true });
      fs.symlinkSync(outside, path.join(skills, "commit", "SKILL.md"));
    } else {
      fs.mkdirSync(skills, { recursive: true });
      fs.symlinkSync(path.dirname(outside), path.join(skills, "commit"));
    }
    const result = models(home, "set", "commit", "opus");
    assert.strictEqual(result.status, 0, result.stderr);
    assert.match(result.stderr, /enlace simbólico/);
    assert.strictEqual(fs.readFileSync(outside, "utf8"), SKILL);
  });
}
