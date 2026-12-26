"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const { PKG_ROOT } = require("../bin/cli.js");
const { tmpDir } = require("./tmp.js");

const CLI = path.join(PKG_ROOT, "bin", "cli.js");
const RULES = "# Agent Configuration\n\nSingle source of truth for all coding agents.\n";
const START_COMMAND = 'node "$HOME/.claude/skills/memory/scripts/mem.js" context';

/** @returns {{ home: string, cwd: string }} an empty fake home and project */
function arrange() {
  return { home: tmpDir("lah-doctor-home-"), cwd: tmpDir("lah-doctor-cwd-") };
}

/** @param {string} base @param {string} rel @param {string} text @returns {string} the file path */
function put(base, rel, text) {
  const file = path.join(base, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

/** @param {string} base @param {string} name @param {string} frontmatter lines after `name:` */
function putSkill(base, name, frontmatter) {
  put(base, `.claude/skills/${name}/SKILL.md`, `---\nname: ${name}\n${frontmatter}\n---\n\n# ${name}\n`);
}

/** @param {{ home: string, cwd: string }} dirs @param {string[]} extra */
function doctor({ home, cwd }, ...extra) {
  return spawnSync(process.execPath, [CLI, "doctor", ...extra], {
    cwd,
    env: { ...process.env, LAH_FAKE_HOME: home, LAH_FAKE_CWD: cwd },
    encoding: "utf8",
    timeout: 30000,
  });
}

/** @param {string} stdout @returns {{ warning: string, action: string }[]} each warning with its action line */
function warnings(stdout) {
  const lines = stdout.split("\n");
  return lines.flatMap((line, at) => (line.startsWith("  ! ") ? [{ warning: line, action: lines[at + 1] }] : []));
}

/** @param {{ home: string, cwd: string }} dirs @returns {string[]} the warnings of a run that must succeed */
function warned(dirs) {
  const res = doctor(dirs);
  assert.strictEqual(res.status, 0, res.stderr);
  const found = warnings(res.stdout);
  for (const { warning, action } of found) assert.match(action, /^ {4}→ \S/, `no action for ${warning}`);
  return found.map(({ warning }) => warning);
}

test("without ~/.claude it reports there is no global install and exits 0", () => {
  const res = doctor(arrange());
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(res.stdout, /sin instalación global/);
  assert.match(res.stdout, /Sin avisos/);
});

test("warns when the harness rules load both from ~/.claude and from the project", () => {
  const dirs = arrange();
  put(dirs.home, ".claude/AGENTS.md", RULES);
  put(dirs.cwd, "AGENTS.md", "# My own rules\n");
  assert.deepStrictEqual(warned(dirs), [], "a project file of the user's own is not a duplicate");

  put(dirs.cwd, "AGENTS.md", RULES);
  const [only, ...rest] = warned(dirs);
  assert.match(only, /reglas del harness.*dos veces/);
  assert.deepStrictEqual(rest, []);
});

test("warns about a skill present in ~/.claude/skills and in .claude/skills, not when both are one folder", () => {
  const dirs = arrange();
  putSkill(dirs.home, "mine", "description: A.");
  putSkill(dirs.cwd, "mine", "description: A.");
  putSkill(dirs.cwd, "other", "description: B.");
  const [only, ...rest] = warned(dirs);
  assert.match(only, /duplicadas.*: mine$/);
  assert.deepStrictEqual(rest, []);

  assert.deepStrictEqual(warned({ home: dirs.home, cwd: dirs.home }), []);
});

test("adds up the descriptions that always use context and lists the five largest, without the explicit-only ones", () => {
  const dirs = arrange();
  for (const [name, size] of [["a", 10], ["b", 20], ["c", 30], ["d", 40], ["e", 50]]) {
    putSkill(dirs.home, name, `description: ${"x".repeat(size)}`);
  }
  putSkill(dirs.cwd, "folded", `description: >-\n  ${"y".repeat(40)}\n  ${"y".repeat(40)}`);
  putSkill(dirs.home, "explicit", `description: ${"z".repeat(500)}\ndisable-model-invocation: true`);
  putSkill(dirs.home, "quoted", 'description: "é"');

  const { stdout } = doctor(dirs);

  assert.match(stdout, /siempre en contexto: 233 bytes en 7 skills/);
  const listed = [...stdout.matchAll(/^ +(\d+) {2}(\S+)$/gm)].map((match) => `${match[2]}=${match[1]}`);
  assert.deepStrictEqual(listed, ["folded=81", "e=50", "d=40", "c=30", "b=20"]);
});

test("measures a plain description that continues on the next lines in full", () => {
  const dirs = arrange();
  putSkill(dirs.home, "long", "description: first part\n  second part\nargument-hint: x");
  assert.match(doctor(dirs).stdout, /22 {2}long/);
});

test("warns about an installed skill that differs from the package, ignoring model: and hidden files", () => {
  const dirs = arrange();
  const copy = (base) => fs.cpSync(path.join(PKG_ROOT, "skills", "orchestrate"), path.join(base, ".claude", "skills", "orchestrate"), { recursive: true });
  copy(dirs.home);
  const skill = path.join(dirs.home, ".claude", "skills", "orchestrate", "SKILL.md");
  const shipped = fs.readFileSync(skill, "utf8");
  fs.writeFileSync(skill, shipped.replace("---\n", "---\nmodel: opus\n"));
  put(dirs.home, ".claude/skills/orchestrate/.DS_Store", "junk");
  put(dirs.home, ".claude/skills/orchestrate/notes.md", "mine");
  assert.deepStrictEqual(warned(dirs), []);

  fs.writeFileSync(skill, `${shipped}\nchanged\n`);
  assert.match(warned(dirs).join("\n"), /difiere del paquete.*orchestrate/);

  fs.writeFileSync(skill, shipped);
  fs.rmSync(path.join(dirs.home, ".claude", "skills", "orchestrate", "references"), { recursive: true });
  assert.match(warned(dirs).join("\n"), /difiere del paquete.*orchestrate/, "a missing file of the package");
});

for (const [label, matcher, expected] of [
  ["the matcher an earlier version installed", "startup|resume|compact", 1],
  ["the current matcher", "startup|resume|clear|compact", 0],
  ["a catch-all matcher", ".*", 0],
  ["no matcher", undefined, 0],
  ["a matcher that is not a valid pattern", "(", 1],
]) {
  test(`memory hook with ${label}: ${expected} warning`, () => {
    const dirs = arrange();
    const entry = { matcher, hooks: [{ type: "command", command: START_COMMAND }] };
    put(dirs.home, ".claude/settings.json", JSON.stringify({ hooks: { SessionStart: [entry] } }));
    const found = warned(dirs);
    assert.strictEqual(found.length, expected, found.join("\n"));
    if (expected) assert.match(found[0], /memoria.*\/clear/);
  });
}

test("a settings.json without the memory hook, or with an unexpected shape, raises no warning", () => {
  for (const settings of ["{}", '{"hooks":"x"}', '{"hooks":{"SessionStart":[null,{"matcher":"x"}]}}', "[]"]) {
    const dirs = arrange();
    put(dirs.home, ".claude/settings.json", settings);
    assert.deepStrictEqual(warned(dirs), [], settings);
  }
});

test("an invalid settings.json is a clear error with exit 1 and none of its content", () => {
  const dirs = arrange();
  put(dirs.home, ".claude/settings.json", '{"env":{"TOKEN":"hunter2-secret"},,}');
  const res = doctor(dirs);
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /settings\.json no es JSON válido/);
  assert.doesNotMatch(res.stdout + res.stderr, /hunter2/);
});

test("a skill it cannot read is an error with exit 1", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  const dirs = arrange();
  putSkill(dirs.home, "locked", "description: A.");
  const file = path.join(dirs.home, ".claude", "skills", "locked", "SKILL.md");
  fs.chmodSync(file, 0o000);
  const res = doctor(dirs);
  fs.chmodSync(file, 0o600);
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /no se puede leer.*EACCES/);
});

test("a symlinked skill counts once and a broken link is a warning", { skip: process.platform === "win32" }, () => {
  const dirs = arrange();
  putSkill(dirs.home, "real", "description: abcde");
  const skills = path.join(dirs.home, ".claude", "skills");
  fs.symlinkSync(path.join(skills, "real"), path.join(skills, "alias"));
  fs.symlinkSync(path.join(skills, "nowhere"), path.join(skills, "broken"));

  assert.match(warned(dirs).join("\n"), /enlace roto.*broken$/m);
  assert.match(doctor(dirs).stdout, /5 bytes en 1 skills/);
});

test("changes nothing on disk and refuses arguments", () => {
  const dirs = arrange();
  put(dirs.home, ".claude/AGENTS.md", RULES);
  put(dirs.cwd, "AGENTS.md", RULES);
  const snapshot = () => [dirs.home, dirs.cwd].map((dir) => fs.readdirSync(dir, { recursive: true }).sort());
  const before = snapshot();

  assert.strictEqual(doctor(dirs).status, 0);
  assert.deepStrictEqual(snapshot(), before);

  const res = doctor(dirs, "--fix");
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /doctor no admite argumentos/);
});

test("a project that links to the personal skills is not a second copy of them", { skip: process.platform === "win32" }, () => {
  for (const link of [["skills"], ["skills", "orchestrate"]]) {
    const dirs = arrange();
    putSkill(dirs.home, "orchestrate", "description: A.");
    const at = path.join(dirs.cwd, ".claude", ...link);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(path.join(dirs.home, ".claude", ...link), at);

    const [only, ...rest] = warned(dirs);

    assert.match(only, /~\/\.claude\/skills difiere del paquete/, link.join("/"));
    assert.deepStrictEqual(rest, [], `${link.join("/")}: no duplicate and no second report`);
  }
});

test("the actions that reinstall keep the tools and the profile, and the rules one spares shared projects", () => {
  const dirs = arrange();
  put(dirs.home, ".claude/AGENTS.md", RULES);
  put(dirs.cwd, "AGENTS.md", RULES);
  putSkill(dirs.home, "orchestrate", "description: A.");
  putSkill(dirs.cwd, "plan-flow", "description: B.");
  const entry = { matcher: "startup", hooks: [{ type: "command", command: START_COMMAND }] };
  put(dirs.home, ".claude/settings.json", JSON.stringify({ hooks: { SessionStart: [entry] } }));

  const actions = warnings(doctor(dirs).stdout).map(({ action }) => action);

  const reinstalls = actions.filter((action) => action.includes("npx lean-agent-harness"));
  assert.strictEqual(reinstalls.length, 3);
  for (const action of reinstalls) assert.match(action, /--(global|local) --auto.*--profile/);
  assert.match(actions[0], /Si el proyecto es solo tuyo/);
});
