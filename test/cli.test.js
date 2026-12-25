"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { deployLocal, deployGlobal, deployTarget, parseManifest, writeInstruction, PKG_ROOT, version } = require("../bin/cli.js");
const { tmpDir: makeTmpDir } = require("./tmp.js");
const agentsMd = fs.readFileSync(path.join(PKG_ROOT, "AGENTS.md"), "utf8");
const claudeMd = fs.readFileSync(path.join(PKG_ROOT, "CLAUDE.md"), "utf8");

/** @param {Record<string,string>} env vars to set during fn @param {() => void} fn */
function withEnv(env, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(env)) {
    prev[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function tmpDir() {
  return makeTmpDir("lah-test-");
}

test("local deploy writes root instructions once and skills in each native location", () => {
  const cwd = tmpDir();
  withEnv({ LAH_FAKE_CWD: cwd }, () => {
    deployLocal();
    const at = (...p) => path.join(cwd, ...p);
    assert.strictEqual(fs.readFileSync(at("AGENTS.md"), "utf8"), agentsMd);
    assert.ok(fs.existsSync(at("CLAUDE.md")));
    assert.ok(fs.existsSync(at("GLOSSARY.md")));
    for (const root of [".claude", ".agents"]) {
      for (const skill of ["testing", "plan-flow", "orchestrate", "review-audit", "commit"]) {
        assert.ok(fs.existsSync(at(root, "skills", skill, "SKILL.md")), `${root}/skills/${skill}`);
      }
    }
    assert.ok(fs.existsSync(at(".opencode", "commands", "plan-flow.md")));
  });
});

test("local deploy has no duplicated instructions and no legacy command/agent dirs", () => {
  const cwd = tmpDir();
  withEnv({ LAH_FAKE_CWD: cwd }, () => {
    deployLocal();
    for (const dup of [".claude/AGENTS.md", ".pi", ".cursor", ".codex", ".copilot", ".github", ".claude/commands", ".claude/agents", "skills", "commands", "agents"]) {
      assert.strictEqual(fs.existsSync(path.join(cwd, dup)), false, `${dup} must not be deployed`);
    }
  });
});

test("GLOSSARY.md is a seed: an existing project glossary is never overwritten", () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, "GLOSSARY.md"), "my domain terms");
  withEnv({ LAH_FAKE_CWD: cwd }, () => {
    deployLocal();
    assert.strictEqual(fs.readFileSync(path.join(cwd, "GLOSSARY.md"), "utf8"), "my domain terms");
    assert.strictEqual(fs.existsSync(path.join(cwd, "GLOSSARY.md.bak")), false);
  });
});

test("local deploy preserves a divergent user AGENTS.md: original in .bak, rules in context", () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, "AGENTS.md"), "custom user rules");
  withEnv({ LAH_FAKE_CWD: cwd }, () => {
    deployLocal();
    assert.strictEqual(
      fs.readFileSync(path.join(cwd, "AGENTS.md.bak"), "utf8"),
      "custom user rules",
      "user version must survive in .bak",
    );
    const merged = fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8");
    assert.ok(merged.startsWith(agentsMd), "harness rules must lead the deployed file");
    assert.ok(
      merged.includes("<!-- lah:project-rules:start -->\n## Project Rules\n\ncustom user rules\n<!-- lah:project-rules:end -->"),
      "user rules must stay in the agent's context",
    );
  });
});

test("local deploy does not create .bak when the destination already matches", () => {
  const cwd = tmpDir();
  withEnv({ LAH_FAKE_CWD: cwd }, () => {
    deployLocal();
    deployLocal(); // second run: identical payload, no divergence
    assert.strictEqual(fs.existsSync(path.join(cwd, "AGENTS.md.bak")), false);
  });
});

test("global deploy populates native user-home layouts", () => {
  const home = tmpDir();
  withEnv({ LAH_FAKE_HOME: home }, () => {
    deployGlobal();
    const at = (...p) => path.join(home, ...p);
    assert.strictEqual(fs.readFileSync(at(".pi", "agent", "AGENTS.md"), "utf8"), agentsMd);
    assert.strictEqual(fs.readFileSync(at(".codex", "AGENTS.md"), "utf8"), agentsMd);
    assert.strictEqual(fs.readFileSync(at(".config", "opencode", "AGENTS.md"), "utf8"), agentsMd);
    assert.ok(fs.existsSync(at(".copilot", "copilot-instructions.md")));
    assert.ok(fs.existsSync(at(".claude", "CLAUDE.md")));
    assert.ok(fs.existsSync(at(".claude", "skills", "plan-flow", "SKILL.md")));
    assert.ok(fs.existsSync(at(".agents", "skills", "plan-flow", "SKILL.md")));
    assert.ok(fs.existsSync(at(".config", "opencode", "commands", "commit.md")));
    assert.strictEqual(fs.existsSync(at(".codex", "prompts")), false, "Codex custom prompts are deprecated");
  });
});

test("deployTarget reports failure on an unwritable base instead of crashing", () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, "afile"), "x");
  const ok = deployTarget({
    name: "Broken",
    base: path.join(cwd, "afile", "nested"),
    entries: [{ kind: "dir", src: "skills", dest: "skills", mode: "" }],
  });
  assert.strictEqual(ok, false);
});

test("CLI --version prints the package version", () => {
  const res = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "cli.js"), "--version"], {
    encoding: "utf8",
  });
  assert.strictEqual(res.status, 0);
  assert.match(res.stdout.trim(), /^\d+\.\d+\.\d+$/);
  assert.strictEqual(res.stdout.trim(), version);
});

test("CLI --help exits 0 and lists environments", () => {
  const res = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "cli.js"), "--help"], {
    encoding: "utf8",
  });
  assert.strictEqual(res.status, 0);
  assert.match(res.stdout, /Claude Code/);
});

test("CLI rejects unknown flags with exit code 1", () => {
  const res = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "cli.js"), "--bogus-flag"], {
    encoding: "utf8",
  });
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /Flag desconocido/);
});

/** @param {string} root @returns {Record<string,string>} relative path -> content */
function snapshot(root) {
  /** @type {Record<string,string>} */
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(root, full)] = fs.readFileSync(full, "utf8");
    }
  };
  walk(root);
  return out;
}

const WORKFLOW_SKILLS = ["plan-flow", "orchestrate", "review-audit", "commit"];

test("every skill has name (matching its folder) and description frontmatter", () => {
  const root = path.join(PKG_ROOT, "skills");
  for (const d of fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const text = fs.readFileSync(path.join(root, d.name, "SKILL.md"), "utf8");
    const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(fm, `${d.name}: frontmatter`);
    assert.match(fm[1], new RegExp(`^name: ${d.name}$`, "m"), `${d.name}: name`);
    assert.match(fm[1], /^description: .{20,}$/m, `${d.name}: description`);
  }
});

test("workflow skills are explicit-only so they cost no standing tokens", () => {
  for (const name of WORKFLOW_SKILLS) {
    const text = fs.readFileSync(path.join(PKG_ROOT, "skills", name, "SKILL.md"), "utf8");
    assert.match(text, /^disable-model-invocation: true$/m, name);
    const codexPolicy = fs.readFileSync(path.join(PKG_ROOT, "skills", name, "agents", "openai.yaml"), "utf8");
    assert.match(codexPolicy, /allow_implicit_invocation: false/, `${name}: Codex policy`);
  }
});

test("each workflow skill has an OpenCode command stub pointing at it", () => {
  for (const name of WORKFLOW_SKILLS) {
    const stub = fs.readFileSync(path.join(PKG_ROOT, "adapters", "opencode", "commands", `${name}.md`), "utf8");
    assert.match(stub, new RegExp(`\\\`${name}\\\` skill`), name);
  }
});

test("test-app is explicit-only, in both profiles, with a Codex policy and an OpenCode command", () => {
  const read = (/** @type {string[]} */ ...parts) => fs.readFileSync(path.join(PKG_ROOT, ...parts), "utf8");
  assert.match(read("skills", "test-app", "SKILL.md"), /^disable-model-invocation: true$/m);
  assert.match(read("skills", "test-app", "agents", "openai.yaml"), /allow_implicit_invocation: false/);
  assert.match(read("adapters", "opencode", "commands", "test-app.md"), /`test-app` skill/);
  assert.doesNotMatch(read("profile-extras.txt"), /^test-app$/m);
});

test("shared instructions never hardcode skill file paths and legacy dirs are gone", () => {
  assert.doesNotMatch(agentsMd, /skills\/[<\w-]+\/SKILL\.md/);
  assert.strictEqual(fs.existsSync(path.join(PKG_ROOT, "commands")), false);
  assert.strictEqual(fs.existsSync(path.join(PKG_ROOT, "agents")), false);
});

test("token budget: standing context stays small", () => {
  const read = (...p) => fs.readFileSync(path.join(PKG_ROOT, ...p), "utf8").replace(/\r/g, "");
  assert.ok(Buffer.byteLength(read("AGENTS.md")) <= 3600, "AGENTS.md exceeds 3600 bytes");
  assert.ok(read("AGENTS.md").includes("* **Destructive commands**"), "Hard Rule Destructive commands");
  for (const rule of ["Circuit Breaker", "Zero-Hang", "Strict Typing, no placeholders", "Dependencies", "Secrets", "Slice rollback"]) {
    assert.ok(read("AGENTS.md").includes(`* **${rule}:**`), `Hard Rule ${rule}`);
  }
  assert.ok(Buffer.byteLength(read("templates", "GLOSSARY.md")) <= 1500, "seeded GLOSSARY.md exceeds 1500 bytes");
  for (const d of fs.readdirSync(path.join(PKG_ROOT, "skills"), { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const fm = read("skills", d.name, "SKILL.md").match(/^---\n([\s\S]*?)\n---\n/)[1];
    if (/^disable-model-invocation: true$/m.test(fm)) continue;
    const description = fm.match(/^description: (.*)$/m)[1];
    assert.ok(description.length <= 160, `${d.name}: description is ${description.length} chars (max 160)`);
  }
});

test("workflow skills reference AGENTS.md rules instead of restating them, with no undefined personas", () => {
  for (const name of ["plan-flow", "orchestrate"]) {
    const text = fs.readFileSync(path.join(PKG_ROOT, "skills", name, "SKILL.md"), "utf8");
    assert.doesNotMatch(text, /tony-stark/, `${name}: undefined persona`);
  }
  const orchestrate = fs.readFileSync(path.join(PKG_ROOT, "skills", "orchestrate", "SKILL.md"), "utf8");
  assert.doesNotMatch(orchestrate, /After 2 consecutive failed fixes/, "Circuit Breaker restated; reference AGENTS.md");
  assert.match(orchestrate, /git switch -c feature\//, "orchestrate must create the feature branch");
});

const EXTRA_SKILLS = ["impeccable", "humanizer", "diagram-design", "db-migration", "memory"];

for (const mode of ["local", "global"]) {
  test(`profile core skips the extra skills (${mode})`, () => {
    const root = tmpDir();
    const cli = runCliGuard([`--${mode}`, "--profile", "core"], root);
    assert.strictEqual(cli.status, 0, cli.stderr);
    for (const skill of EXTRA_SKILLS) {
      assert.strictEqual(fs.existsSync(path.join(root, ".claude", "skills", skill)), false, `${skill} must be skipped`);
    }
    for (const skill of ["testing", "plan-flow", "commit", "security-audit", "diagnosing-bugs"]) {
      assert.ok(fs.existsSync(path.join(root, ".claude", "skills", skill, "SKILL.md")), `${skill} must be kept`);
    }
  });
}

test("profile full is the default and an unknown profile is rejected", () => {
  const cwd = tmpDir();
  const run = (...args) =>
    spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "cli.js"), ...args], {
      env: { ...process.env, LAH_FAKE_HOME: cwd, LAH_FAKE_CWD: cwd },
      cwd,
      encoding: "utf8",
    });
  assert.strictEqual(run().status, 0);
  for (const skill of EXTRA_SKILLS) assert.ok(fs.existsSync(path.join(cwd, ".claude", "skills", skill)), skill);
  const bad = run("--profile", "huge");
  assert.notStrictEqual(bad.status, 0);
  assert.match(bad.stderr, /Perfil desconocido.*core \| daily-core \| full/s);
});

test("each SKILL.md stays within 3000 bytes and every referenced file ships", () => {
  const root = path.join(PKG_ROOT, "skills");
  for (const d of fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const text = fs.readFileSync(path.join(root, d.name, "SKILL.md"), "utf8");
    assert.ok(Buffer.byteLength(text) <= 3000, `${d.name}: SKILL.md is ${Buffer.byteLength(text)} bytes (max 3000); move detail to references/`);
    for (const [, ref] of text.matchAll(/`(references\/[\w.-]+)`/g)) {
      assert.ok(fs.existsSync(path.join(root, d.name, ref)), `${d.name}: missing ${ref}`);
    }
  }
});

/** @returns {string} the orchestrate skill followed by the reference files it points to */
function orchestrateWithReferences() {
  const dir = path.join(PKG_ROOT, "skills", "orchestrate");
  const references = fs.readdirSync(path.join(dir, "references")).sort().map((name) => fs.readFileSync(path.join(dir, "references", name), "utf8"));
  return [fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), ...references].join("\n");
}

test("workflow skills define risk tiers and fresh-context review for high risk only", () => {
  const skill = (name) => fs.readFileSync(path.join(PKG_ROOT, "skills", name, "SKILL.md"), "utf8");
  assert.match(skill("plan-flow"), /\*\*Risk:\*\* low\|high/, "plan-flow must tag each slice with a risk tier");
  assert.match(skill("review-audit"), /Risk: high/, "review-audit: high-risk path");
  assert.match(skill("review-audit"), /fresh context/i, "review-audit: fresh-context reviewer");
  assert.doesNotMatch(orchestrateWithReferences(), /fresh context|subagent/i, "orchestrate spawns no verifier");
  assert.match(agentsMd, /Risk Tier|high-risk/i, "AGENTS.md must name the high-risk items once");
});

test("verification output and the glossary enter the context trimmed", () => {
  const skill = (name) => fs.readFileSync(path.join(PKG_ROOT, "skills", name, "SKILL.md"), "utf8");
  assert.match(agentsMd, /2>&1 \| tail -n 30/, "AGENTS.md: trimmed verification runs");
  assert.match(agentsMd, /summary line, not the exit code/i, "AGENTS.md: a pipe hides the exit code");
  assert.match(agentsMd, /affected test file/i, "AGENTS.md: full suite only at the DoD");
  assert.match(agentsMd, /grep `GLOSSARY\.md`/i, "AGENTS.md: search the glossary");
  for (const name of ["plan-flow", "review-audit"]) assert.match(skill(name), /grep `GLOSSARY\.md`/i, `${name}: search the glossary`);
  assert.match(skill("commit"), /trimmed/i, "commit: gates run trimmed");
  assert.match(skill("plan-flow"), /user's language/i, "plan-flow: the plan is written in the user's language");
});

test("the 400-line change budget is defined once in orchestrate and enforced at commit", () => {
  const commit = fs.readFileSync(path.join(PKG_ROOT, "skills", "commit", "SKILL.md"), "utf8");
  const orchestrate = fs.readFileSync(path.join(PKG_ROOT, "skills", "orchestrate", "SKILL.md"), "utf8");
  assert.match(commit, /400 changed lines/, "commit: enforces the budget");
  assert.match(commit, /Change budget/, "commit: points at the orchestrate rule");
  assert.match(orchestrate, /400 changed lines/, "orchestrate: defines the budget");
  assert.match(orchestrate, /never shrink/i, "orchestrate: no diff shrinking");
});

test("orchestrate runs one slice by default, every pending one with all, and names each stop condition once", () => {
  const text = fs.readFileSync(path.join(PKG_ROOT, "skills", "orchestrate", "SKILL.md"), "utf8");
  const section = (heading) => text.split(`## ${heading}\n`)[1]?.split("\n## ")[0] ?? "";

  assert.match(text, /default: only the next pending slice/, "default: one slice");
  assert.match(text, /`all` runs every pending slice, in order/, "all: the chained run");
  assert.match(section("Stops"), /Without `all`, the run ends after one slice/, "Stops follows the default");
  assert.match(text, /named slice runs alone/, "an argument still selects one slice");
  assert.match(text, /already marked `- \[x\]`.*not rerun/, "a finished slice is reported, not rerun");

  const stops = section("Stops");
  assert.notStrictEqual(stops, "", "a Stops section lists when the run ends");
  for (const [condition, pattern] of [
    ["failed DoD", /failed DoD/g],
    ["Circuit Breaker", /Circuit Breaker/g],
    ["change budget", /400 changed lines/g],
    ["dirty files", /precondition 3/g],
  ]) {
    assert.strictEqual(stops.match(pattern)?.length, 1, `Stops names ${condition} once`);
  }
  assert.match(stops, /precondition 3[^.]*`commit`/, "dirty files ask for commit first");

  assert.strictEqual(text.match(/review-audit/g)?.length, 1, "review-audit is requested once");
  const closing = text.trimEnd().split("\n").pop();
  assert.match(closing, /review-audit/, "the request sits in the closing paragraph");
  assert.match(closing, /remain.*`- \[ \]`/, "a stopped run says which slices remain");
  assert.match(section("Definition of Done (all required before `- [x]`)"), /earlier slices of this plan/, "files of earlier slices count as related");
});

test("verification evidence is a hash of the working diff, so it goes stale on any edit", () => {
  const review = fs.readFileSync(path.join(PKG_ROOT, "skills", "review-audit", "SKILL.md"), "utf8");
  assert.match(review, /git diff HEAD \| git hash-object --stdin/, "hash of the uncommitted diff");
  assert.doesNotMatch(review, /HEAD\^\{tree\}/, "HEAD tree misses uncommitted edits");
  assert.match(review, /needs a new review/i, "a changed diff is reviewed again");
});

test("review reports WARNING and SUGGESTION once and fixes them only when the user names them", () => {
  const review = fs.readFileSync(path.join(PKG_ROOT, "skills", "review-audit", "SKILL.md"), "utf8");
  assert.match(review, /SUGGESTION/, "review: severity tiers");
  assert.match(review, /never trigger fixes on their own/i, "review: non-blocking findings never trigger fixes on their own");
  assert.match(review, /only when the user names them/i, "review: the user can still choose them");
});

test("review-audit numbers the findings, asks once, fixes only the confirmed ones test-first and records the new hash", () => {
  const review = fs.readFileSync(path.join(PKG_ROOT, "skills", "review-audit", "SKILL.md"), "utf8");
  assert.match(review, /numbered/i, "findings are numbered");
  assert.match(review, /ONE question/, "a single confirmation question");
  for (const option of ["`blockers`", "`all`", "`no`"]) assert.ok(review.includes(option), `answer ${option}`);
  assert.match(review, /default[^.\n]*`blockers`[^.\n]*`no`/i, "default answer");
  assert.match(review, /test-first/i, "Correctness fixes start with a failing test");
  assert.match(review, /Circuit Breaker/, "a fix that fails twice stops");
  assert.match(review, /only the fixed (sites|code)/i, "re-verify only what was fixed");
  assert.match(review, /new hash/i, "the verdict records the hash after the fixes");
  assert.match(review, /already committed[^.\n]*(do not|never) offer|no fix offer/i, "committed targets get no fix offer");
  assert.match(review, /fresh context/i, "high-risk fixes are re-verified in a fresh context");
});

test("README and the site say review-audit fixes what the user confirms, not that it only reports", () => {
  const readme = fs.readFileSync(path.join(PKG_ROOT, "README.md"), "utf8");
  const site = fs.readFileSync(path.join(PKG_ROOT, "docs", "index.html"), "utf8");
  const glossary = fs.readFileSync(path.join(PKG_ROOT, "GLOSSARY.md"), "utf8");
  assert.doesNotMatch(readme, /Reports only; Blocker/, "README table");
  assert.doesNotMatch(site, /only reports\. Blocker/, "site card");
  assert.match(readme, /fixes the findings you confirm/i, "README: confirmation");
  assert.match(site, /fixes only what you confirm/i, "site: confirmation");
  assert.match(glossary, /fixed only when the user names them/i, "glossary: Blocker row");
});

test("review-audit has effort levels, a single pass, a verification pass and edits only after confirmation", () => {
  const review = fs.readFileSync(path.join(PKG_ROOT, "skills", "review-audit", "SKILL.md"), "utf8");
  assert.match(review, /^argument-hint: "\[low\|medium\|high\] \[target\]"$/m, "review-audit: level argument");
  for (const level of ["low", "medium", "high"]) assert.match(review, new RegExp(`\\*\\*${level}\\*\\*`), `review-audit: ${level} level`);
  assert.ok(!fs.existsSync(path.join(PKG_ROOT, "skills", "review-rubric")), "the rubric lives inside review-audit");
  for (const axis of ["Correctness", "Readability & Bloat", "Architecture & Boundaries", "Safety & Performance"]) {
    assert.match(review, new RegExp(axis), `review-audit: ${axis} axis`);
  }
  assert.match(review, /single pass/i, "review-audit: one pass over all axes");
  assert.doesNotMatch(review, /per axis|in parallel/i, "review-audit: no subagent per axis");
  assert.match(review, /verif(y|ication) pass/i, "review-audit: findings are re-checked before reporting");
  assert.match(review, /security hotspots?/i, "review-audit: flags hotspots for human review");
  assert.match(review, /never edit[^.\n]*before the user confirms/i, "review-audit: no edit before the confirmation");
});

test("security-audit owns the scan scope; there is no separate code-audit wrapper", () => {
  assert.ok(!fs.existsSync(path.join(PKG_ROOT, "skills", "code-audit")), "code-audit was a shallow wrapper over security-audit");
  const audit = fs.readFileSync(path.join(PKG_ROOT, "skills", "security-audit", "SKILL.md"), "utf8");
  assert.match(audit, /## Scope/, "security-audit: scope section");
  assert.match(audit, /node_modules/, "security-audit: skip list");
  assert.match(audit, /`git status --short -uall` \(staged, unstaged and untracked\)/, "security-audit: no changed file is left out");
  assert.match(audit, /clean tree, the whole workspace/, "security-audit: a clean tree still has a target");
});

test("security-audit verifies findings, reports an exploit scenario and keeps its exclusions in a reference", () => {
  const dir = path.join(PKG_ROOT, "skills", "security-audit");
  const audit = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
  assert.match(audit, /Data Exposure/, "security-audit: data exposure vector");
  assert.match(audit, /Exploit Scenario/, "security-audit: exploit scenario field");
  assert.match(audit, /verif(y|ication) pass/i, "security-audit: findings are re-checked");
  assert.match(audit, /confidence/i, "security-audit: confidence threshold");
  assert.match(audit, /`references\/exclusions\.md`/, "security-audit: points at the exclusions");
  const exclusions = fs.readFileSync(path.join(dir, "references", "exclusions.md"), "utf8");
  assert.match(exclusions, /Environment variables and CLI flags are trusted/, "exclusions: trusted inputs");
  assert.match(exclusions, /Denial of service/i, "exclusions: DoS");
});

test("plan-flow never silently replaces a plan that still has pending items", () => {
  const plan = fs.readFileSync(path.join(PKG_ROOT, "skills", "plan-flow", "SKILL.md"), "utf8");
  assert.match(plan, /Active plan gate/, "plan-flow: gate on an unfinished plan");
  assert.match(plan, /`- \[ \]`/, "plan-flow: looks for pending checklist items");
  assert.match(plan, /replace or continue/i, "plan-flow: asks before replacing");
});

test("plan-flow records a clean baseline and pins edge cases, and stays read-only", () => {
  const plan = fs.readFileSync(path.join(PKG_ROOT, "skills", "plan-flow", "SKILL.md"), "utf8");
  const step4 = plan.match(/4\. \*\*Ground truth:\*\*[^\n]*/)?.[0] ?? "";
  assert.match(step4, /Baseline/, "step 4 records the baseline");
  assert.match(step4, /never edits/, "running the tests keeps plan-flow read-only");
  const step6 = plan.match(/6\. \*\*Slice:\*\*[^\n]*/)?.[0] ?? "";
  assert.match(step6, /five edge cases/, "step 6 caps the edge cases");
  assert.match(step6, /test in RED/, "each edge case gets a test in RED");
  const format = plan.slice(plan.indexOf("## Output format"));
  const sliceHeading = format.indexOf("### Slice N");
  assert.ok(format.indexOf("**Baseline:**") > -1 && format.indexOf("**Baseline:**") < sliceHeading, "Baseline sits under Architecture & Context");
  assert.ok(format.indexOf("**Edge cases") > sliceHeading, "Edge cases sit under the slice");
  const glossary = fs.readFileSync(path.join(PKG_ROOT, "GLOSSARY.md"), "utf8");
  assert.match(glossary, /\| \*\*Baseline\*\* \|/, "the glossary defines Baseline");
  assert.match(glossary, /\| \*\*Edge Cases\*\* \|/, "the glossary defines Edge Cases");
});

test("orchestrate ends every slice with a fixed report table", () => {
  const text = orchestrateWithReferences();
  assert.match(text, /## Slice report/, "orchestrate: report section");
  assert.match(text, /\| Slice \| Files \| RED \| GREEN \| Deviations from plan \|\n/, "orchestrate: report columns");
  assert.match(text, /exact test summary line/i, "orchestrate: RED and GREEN quote the runner");
});

const RETIRED_MARKERS = {
  review: "description: Risk-based audit of uncommitted changes against quality gates before committing. Invoke explicitly.",
  "audit-code": "description: Deep static security audit of a path or the whole workspace. Invoke explicitly.",
  "code-review": "description: Fast, multi-axis technical code review targeting SonarQube quality gates (Bugs, Code Smells), architectural debt, and diff hygiene.",
};
const HIGH_RISK_MARKER = "# High-risk slices (`Risk: high`)";
const LEGACY_SKILL_DIRS = [".claude/skills", ".agents/skills", ".commandcode/skills"];
const LEGACY_COMMANDS = [".opencode/commands/review.md", ".opencode/commands/audit-code.md"];

/** Lays out what a 1.x install left behind: the retired skills and OpenCode commands. */
function seedLegacy(root) {
  for (const dir of LEGACY_SKILL_DIRS) {
    for (const [name, marker] of Object.entries(RETIRED_MARKERS)) {
      const skill = path.join(root, dir, name);
      fs.mkdirSync(skill, { recursive: true });
      fs.writeFileSync(path.join(skill, "SKILL.md"), `---\nname: ${name}\n${marker}\n---\n`);
    }
  }
  fs.mkdirSync(path.join(root, ".opencode", "commands"), { recursive: true });
  for (const file of LEGACY_COMMANDS) {
    const name = path.basename(file, ".md");
    fs.writeFileSync(path.join(root, file), `---\n${RETIRED_MARKERS[name]}\n---\n`);
  }
}

/** @returns {string[]} every path a 1.x install could have left behind */
function legacyPaths() {
  return [...LEGACY_SKILL_DIRS.flatMap((dir) => Object.keys(RETIRED_MARKERS).map((name) => `${dir}/${name}`)), ...LEGACY_COMMANDS];
}

/** Installs a payload in local mode into root. */
function installLocal(payload, root, profile = []) {
  const cli = spawnSync(process.execPath, [path.join(payload, "bin", "cli.js"), "--local", ...profile], {
    env: { ...process.env, LAH_FAKE_HOME: root, LAH_FAKE_CWD: root },
    cwd: root,
    encoding: "utf8",
  });
  assert.strictEqual(cli.status, 0, cli.stderr);
}

test("an install retires the skills and commands removed from the package", () => {
  const root = tmpDir();
  seedLegacy(root);
  installLocal(PKG_ROOT, root);
  for (const rel of legacyPaths()) assert.ok(!fs.existsSync(path.join(root, rel)), `${rel} must be retired`);
});

test("a skill that reuses a retired name but is not the shipped one is kept", () => {
  const root = tmpDir();
  seedLegacy(root);
  fs.writeFileSync(path.join(root, ".claude", "skills", "review", "SKILL.md"), "---\nname: review\ndescription: my own review\n---\n");
  installLocal(PKG_ROOT, root);
  assert.match(fs.readFileSync(path.join(root, ".claude", "skills", "review", "SKILL.md"), "utf8"), /my own review/);
  assert.ok(!fs.existsSync(path.join(root, ".claude", "skills", "audit-code")), "the shipped one is still retired");
});

test("an install retires the deployed high-risk verification reference", () => {
  const root = tmpDir();
  const rel = path.join(".claude", "skills", "orchestrate", "references", "high-risk.md");
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), `${HIGH_RISK_MARKER}\n\nold text\n`);
  installLocal(PKG_ROOT, root);
  assert.ok(!fs.existsSync(path.join(root, rel)), `${rel} must be retired`);
});

test("retiring is idempotent and the core profile retires too", () => {
  const root = tmpDir();
  seedLegacy(root);
  installLocal(PKG_ROOT, root, ["--profile", "core"]);
  const first = snapshot(root);
  installLocal(PKG_ROOT, root, ["--profile", "core"]);
  assert.deepStrictEqual(snapshot(root), first);
  for (const rel of legacyPaths()) assert.ok(!fs.existsSync(path.join(root, rel)), `${rel} must be retired`);
});

test("a retired name that the package ships again is never deleted", () => {
  const payload = copyPayload();
  const reborn = "---\nname: review\n" + RETIRED_MARKERS.review + "\n---\nreborn\n";
  fs.mkdirSync(path.join(payload, "skills", "review"), { recursive: true });
  fs.writeFileSync(path.join(payload, "skills", "review", "SKILL.md"), reborn);
  const root = tmpDir();
  seedLegacy(root);
  installLocal(payload, root);
  assert.strictEqual(fs.readFileSync(path.join(root, ".claude", "skills", "review", "SKILL.md"), "utf8"), reborn);
});

test("a retired entry that climbs out of its directory is ignored", () => {
  const payload = copyPayload();
  fs.appendFileSync(path.join(payload, "retired.tsv"), `skills/../victim.txt\t${RETIRED_MARKERS.review}\n`);
  const root = tmpDir();
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude", "victim.txt"), RETIRED_MARKERS.review + "\n");
  installLocal(payload, root);
  assert.ok(fs.existsSync(path.join(root, ".claude", "victim.txt")), "outside the skills directory");
});

/** Seeds a user file under the deployed .claude tree, with a blank line like any real SKILL.md. */
function seedUserSkill(root, rel, content) {
  const file = path.join(root, ".claude", rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

test("a retired.tsv row without a marker never deletes a user skill", () => {
  const payload = copyPayload();
  fs.appendFileSync(path.join(payload, "retired.tsv"), "skills/no-tab\nskills/trailing-tab\t\n");
  const root = tmpDir();
  for (const name of ["no-tab", "trailing-tab"]) seedUserSkill(root, `skills/${name}/SKILL.md`, `name: ${name}\n\nmine\n`);
  installLocal(payload, root);
  for (const name of ["no-tab", "trailing-tab"]) assert.ok(fs.existsSync(path.join(root, ".claude", "skills", name)), `${name} must survive`);
});

test("a retired.tsv entry that names the deployed directory itself is ignored", () => {
  const payload = copyPayload();
  fs.appendFileSync(path.join(payload, "retired.tsv"), `skills/\t${RETIRED_MARKERS.review}\nskills/.\t${RETIRED_MARKERS.review}\n`);
  const root = tmpDir();
  seedUserSkill(root, "skills/SKILL.md", RETIRED_MARKERS.review + "\n");
  seedUserSkill(root, "skills/keep/SKILL.md", "keep\n");
  installLocal(payload, root);
  assert.ok(fs.existsSync(path.join(root, ".claude", "skills", "keep", "SKILL.md")), "the skills directory must survive");
});

test("retired.tsv rows with extra tabs are skipped and a last line without newline is read", () => {
  const payload = copyPayload();
  const file = path.join(payload, "retired.tsv");
  fs.appendFileSync(file, `skills/double-tab\t\t${RETIRED_MARKERS.review}`);
  const root = tmpDir();
  seedLegacy(root);
  seedUserSkill(root, "skills/double-tab/SKILL.md", RETIRED_MARKERS.review + "\n");
  installLocal(payload, root);
  assert.ok(fs.existsSync(path.join(root, ".claude", "skills", "double-tab")), "a row with extra tabs is skipped");
  fs.writeFileSync(file, fs.readFileSync(path.join(PKG_ROOT, "retired.tsv"), "utf8").trimEnd());
  const second = tmpDir();
  seedLegacy(second);
  installLocal(payload, second);
  for (const rel of legacyPaths()) assert.ok(!fs.existsSync(path.join(second, rel)), `${rel} must be retired even without a final newline`);
});

test("a retired path that goes through a symlinked directory is never followed", () => {
  const payload = copyPayload();
  fs.appendFileSync(path.join(payload, "retired.tsv"), `skills/sub/victim\t${RETIRED_MARKERS.review}\n`);
  const root = tmpDir();
  const outside = tmpDir();
  fs.mkdirSync(path.join(outside, "victim"), { recursive: true });
  fs.writeFileSync(path.join(outside, "victim", "SKILL.md"), RETIRED_MARKERS.review + "\n");
  fs.mkdirSync(path.join(root, ".claude", "skills"), { recursive: true });
  fs.symlinkSync(outside, path.join(root, ".claude", "skills", "sub"));
  installLocal(payload, root);
  assert.ok(fs.existsSync(path.join(outside, "victim", "SKILL.md")), "the symlink target must survive");
});

test("a deep retired row whose middle component is a regular file is skipped", () => {
  const payload = copyPayload();
  fs.appendFileSync(path.join(payload, "retired.tsv"), `skills/a/b/c\t${RETIRED_MARKERS.review}\n`);
  const root = tmpDir();
  seedUserSkill(root, "skills/a", "i am a file\n");
  installLocal(payload, root);
  assert.strictEqual(fs.readFileSync(path.join(root, ".claude", "skills", "a"), "utf8"), "i am a file\n");
});

test("rows with an empty path segment or a marker that differs only by spaces delete nothing", () => {
  const payload = copyPayload();
  fs.appendFileSync(path.join(payload, "retired.tsv"), `skills//x\t${RETIRED_MARKERS.review}\nskills/spaced\t  ${RETIRED_MARKERS.review}\n`);
  const root = tmpDir();
  for (const name of ["x", "spaced"]) seedUserSkill(root, `skills/${name}/SKILL.md`, RETIRED_MARKERS.review + "\n");
  installLocal(payload, root);
  for (const name of ["x", "spaced"]) assert.ok(fs.existsSync(path.join(root, ".claude", "skills", name)), `${name} must survive`);
});

test("retired.tsv ships in the npm tarball", () => {
  const { files } = require("../package.json");
  assert.ok(files.includes("retired.tsv"), 'package.json "files" must list retired.tsv');
});

test("the glossary and the manifest point at retired.tsv", () => {
  for (const file of ["GLOSSARY.md", "manifest.tsv"]) {
    assert.match(fs.readFileSync(path.join(PKG_ROOT, file), "utf8"), /retired\.tsv/, `${file} must name retired.tsv`);
  }
});

/** A fresh copy of the package payload (no .git, no .tasks), so a test can alter it. */
function copyPayload() {
  const payload = tmpDir();
  fs.cpSync(PKG_ROOT, payload, {
    recursive: true,
    filter: (from) => !from.split(path.sep).some((part) => part === ".git" || part === ".tasks"),
  });
  return payload;
}

const HIDDEN_IN_PAYLOAD = [
  "skills/.DS_Store",
  "skills/pull-request/.DS_Store",
  "skills/pull-request/scripts/.DS_Store",
  "skills/pull-request/.hidden/note.md",
  "skills/pull-request/.hidden/deeper/.keep",
];

/** @param {string} dir @returns {string[]} files under dir whose path has no component starting with a dot */
function visibleFiles(dir) {
  return Object.keys(snapshot(dir)).filter((rel) => !rel.split("/").some((part) => part.startsWith(".")));
}

/** @param {string} root a deployed tree @returns {string[]} files below a deployed directory (.claude/skills/...) that sit under a hidden name */
function hiddenBelowDeployedDirs(root) {
  return Object.keys(snapshot(root)).filter((rel) => rel.split("/").slice(2).some((part) => part.startsWith(".")));
}

for (const profile of [[], ["--profile", "core"]]) {
  test(`dotfiles and dot directories are skipped at every depth (${profile.join(" ") || "full"})`, () => {
    const payload = copyPayload();
    for (const rel of ["skills/.DS_Store", ...HIDDEN_IN_PAYLOAD]) {
      fs.mkdirSync(path.dirname(path.join(payload, rel)), { recursive: true });
      fs.writeFileSync(path.join(payload, rel), "finder junk");
    }
    const root = tmpDir();

    installLocal(payload, root, profile);

    assert.deepStrictEqual(hiddenBelowDeployedDirs(root), [], "no hidden path may be deployed");
    assert.strictEqual(fs.existsSync(path.join(root, ".claude", "skills", ".DS_Store")), false);
    const shipped = visibleFiles(path.join(payload, "skills", "pull-request")).sort();
    const deployed = visibleFiles(path.join(root, ".claude", "skills", "pull-request")).sort();
    assert.deepStrictEqual(deployed, shipped, "every visible file of the skill still ships");
  });
}

test("a dotfile the user already keeps inside a deployed skill survives a reinstall", () => {
  const payload = copyPayload();
  fs.writeFileSync(path.join(payload, "skills", "pull-request", ".DS_Store"), "finder junk");
  const root = tmpDir();
  seedUserSkill(root, "skills/pull-request/.mine", "mine\n");

  installLocal(payload, root);

  assert.strictEqual(fs.readFileSync(path.join(root, ".claude", "skills", "pull-request", ".mine"), "utf8"), "mine\n");
  assert.ok(!fs.existsSync(path.join(root, ".claude", "skills", "pull-request", ".DS_Store")));
});

for (const broken of [false, true]) {
  test(`install.sh leaves nothing in TMPDIR (${broken ? "when the install fails" : "after a normal install"})`, () => {
    const home = tmpDir();
    const scratch = tmpDir();
    const { url } = packPayload();
    if (broken) fs.writeFileSync(path.join(home, ".claude"), "a file where the installer needs the directory\n");

    const sh = runShDownload(home, { LAH_ARCHIVE_URL: url, TMPDIR: scratch });

    assert.strictEqual(sh.status === 0, !broken, sh.stderr);
    assert.deepStrictEqual(fs.readdirSync(scratch), []);
  });
}

test("package is publishable: author, shipped changelog, and an entry for the current version", () => {
  const pkg = require("../package.json");
  assert.match(pkg.author, /\S/, "author");
  assert.ok(pkg.files.includes("CHANGELOG.md"), "CHANGELOG.md must ship in the tarball");
  const changelog = fs.readFileSync(path.join(PKG_ROOT, "CHANGELOG.md"), "utf8");
  assert.match(changelog, new RegExp(`^## \\[${version.replaceAll(".", "\\.")}\\]`, "m"), `changelog entry for ${version}`);
});

test("a later divergence never overwrites an earlier backup", () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, "AGENTS.md"), "original user rules");
  withEnv({ LAH_FAKE_CWD: cwd }, () => {
    deployLocal();
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "edited after first install");
    deployLocal();
  });
  assert.strictEqual(fs.readFileSync(path.join(cwd, "AGENTS.md.bak"), "utf8"), "original user rules");
  assert.strictEqual(fs.readFileSync(path.join(cwd, "AGENTS.md.bak.1"), "utf8"), "edited after first install");
});

test("merge: a divergent user AGENTS.md survives in context as a Project Rules section", () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, "AGENTS.md"), "my own project rules\n");
  withEnv({ LAH_FAKE_CWD: cwd }, () => {
    deployLocal();
    const merged = fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8");
    assert.ok(merged.startsWith(agentsMd), "harness rules must lead the deployed file");
    assert.ok(
      merged.includes("<!-- lah:project-rules:start -->\n## Project Rules\n\nmy own project rules\n<!-- lah:project-rules:end -->"),
      "user rules must stay in the agent's context",
    );
    assert.strictEqual(fs.readFileSync(path.join(cwd, "AGENTS.md.bak"), "utf8"), "my own project rules\n");
  });
});

test("merge: reinstalling the same payload over a merged file changes nothing and adds no backup", () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, "AGENTS.md"), "my own project rules\n");
  withEnv({ LAH_FAKE_CWD: cwd }, () => {
    deployLocal();
    const before = fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8");
    deployLocal();
    assert.strictEqual(fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8"), before);
    assert.strictEqual(fs.existsSync(path.join(cwd, "AGENTS.md.bak.1")), false);
  });
});

test("merge: a payload upgrade replaces only the harness part and keeps the user section", () => {
  const dir = tmpDir();
  const src = path.join(dir, "AGENTS.md");
  const dest = path.join(dir, "dest.md");
  fs.writeFileSync(src, "harness rules v1\n");
  fs.writeFileSync(dest, "user rules\n");
  writeInstruction(src, dest, "merge");
  fs.writeFileSync(src, "harness rules v2\n");
  writeInstruction(src, dest, "merge");
  const merged = fs.readFileSync(dest, "utf8");
  assert.ok(merged.startsWith("harness rules v2\n"));
  assert.ok(merged.includes("## Project Rules\n\nuser rules\n<!-- lah:project-rules:end -->"));
  assert.doesNotMatch(merged, /harness rules v1/);
});

test("merge: a harness-generated file is replaced bare, never absorbed as project rules", () => {
  const dir = tmpDir();
  const src = path.join(dir, "AGENTS.md");
  const dest = path.join(dir, "dest.md");
  fs.writeFileSync(src, "harness rules v2\n");
  const generated = [
    "<!-- Managed by lean-agent-harness -->\nharness rules v1\n",
    "harness rules v1\nSingle source of truth for all coding agents.\n",
  ];
  for (const old of generated) {
    fs.writeFileSync(dest, old);
    writeInstruction(src, dest, "merge");
    assert.strictEqual(fs.readFileSync(dest, "utf8"), "harness rules v2\n", JSON.stringify(old));
  }
});

/** The CLAUDE.md stub exactly as the v1.3.2 installer deployed it (before any harness marker existed). */
const V132_CLAUDE_MD = [
  "# Claude Code Project Configuration",
  "",
  "Single source of truth is defined in `AGENTS.md`. All directives, subagents, skills, and lifecycle commands apply here.",
  "",
  "Read and adhere strictly to:",
  "@AGENTS.md",
  "",
  "## Fast Command Reference",
  "- `/plan-flow <task>`: Read-only architecture analysis & ODD milestone checklist.",
  "- `/orchestrate <task>`: Step-by-step implementation, RED-GREEN loop, and DoD validation.",
  "- `/review-audit [target]`: Risk-based git diff audit against SonarQube quality gates.",
  "- `/commit [hint]`: Quality gate verification and atomic Conventional Commit.",
].join("\n");

test("merge: a CLAUDE.md deployed by a previous release is upgraded bare, never absorbed", () => {
  const dir = tmpDir();
  const src = path.join(dir, "CLAUDE.md");
  const dest = path.join(dir, "dest.md");
  fs.writeFileSync(src, "new stub\n");
  fs.writeFileSync(dest, V132_CLAUDE_MD);
  writeInstruction(src, dest, "merge");
  assert.strictEqual(fs.readFileSync(dest, "utf8"), "new stub\n", "the 1.x stub must not become project rules");
});

test("CLAUDE.md imports AGENTS.md, restates none of it and stays recognisable to the installers", () => {
  assert.match(claudeMd, /^@AGENTS\.md$/m);
  assert.match(claudeMd, /^<!-- Managed by lean-agent-harness\. -->\n# Claude Code Project Configuration\n/);
  assert.doesNotMatch(claudeMd, /SonarQube|subagent|Fast Command Reference|\/(plan-flow|orchestrate|review-audit|commit)/i);
});

test("merge: the 3.6.0 CLAUDE.md is upgraded with a backup, keeping only the Project Rules section", () => {
  const stub360 = `<!-- Managed by lean-agent-harness. -->\n${V132_CLAUDE_MD}\n`;
  const section = "<!-- lah:project-rules:start -->\n## Project Rules\n\nmy claude rules\n<!-- lah:project-rules:end -->\n";
  const cases = [
    { deployed: stub360, expected: claudeMd },
    { deployed: `${stub360}\n${section}`, expected: `${claudeMd}\n${section}` },
  ];
  for (const { deployed, expected } of cases) {
    const dest = path.join(tmpDir(), "CLAUDE.md");
    fs.writeFileSync(dest, deployed);
    writeInstruction(path.join(PKG_ROOT, "CLAUDE.md"), dest, "merge");
    assert.strictEqual(fs.readFileSync(dest, "utf8"), expected);
    assert.strictEqual(fs.readFileSync(`${dest}.bak`, "utf8"), deployed);
  }
});

test("merge: a divergent user CLAUDE.md keeps its rules in context too", () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, "CLAUDE.md"), "my claude rules\n");
  withEnv({ LAH_FAKE_CWD: cwd }, () => {
    deployLocal();
    const merged = fs.readFileSync(path.join(cwd, "CLAUDE.md"), "utf8");
    assert.ok(merged.startsWith(claudeMd), "harness stub must lead the deployed file");
    assert.ok(merged.includes("## Project Rules\n\nmy claude rules\n"));
    assert.strictEqual(fs.readFileSync(path.join(cwd, "CLAUDE.md.bak"), "utf8"), "my claude rules\n");
  });
});

test("plain file rows never absorb: a divergent dest is backed up and replaced", () => {
  const dir = tmpDir();
  const src = path.join(dir, "src.rules");
  const dest = path.join(dir, "lah.rules");
  fs.writeFileSync(src, "new rules\n");
  fs.writeFileSync(dest, "old edited rules\n");
  writeInstruction(src, dest, "");
  assert.strictEqual(fs.readFileSync(dest, "utf8"), "new rules\n");
  assert.strictEqual(fs.readFileSync(`${dest}.bak`, "utf8"), "old edited rules\n");
});

test("every AGENTS.md/CLAUDE.md manifest row deploys in merge mode", () => {
  const rows = parseManifest(fs.readFileSync(path.join(PKG_ROOT, "manifest.tsv"), "utf8"));
  const stubs = rows.filter((r) => r.entry.kind === "file" && /(?:^|\/)(AGENTS|CLAUDE)\.md$/.test(r.entry.src));
  assert.strictEqual(stubs.length, 9, "two local rows plus seven global user-home rows");
  for (const r of stubs) {
    assert.strictEqual(r.entry.mode, "merge", `${r.scope}/${r.target}: ${r.entry.src}`);
  }
});

test("parseManifest rejects a row with the wrong column count and names its line", () => {
  assert.throws(
    () => parseManifest("# header\nlocal\tcore\tfile\tAGENTS.md\n"),
    /manifest\.tsv line 2: expected 5 or 6 columns, got 4/,
  );
});

/** Packs a copy of the payload as a GitHub-style archive (one top-level folder). */
function packPayload() {
  const stage = tmpDir();
  fs.renameSync(copyPayload(), path.join(stage, "lean-agent-harness-1.2.0"));
  const archive = path.join(tmpDir(), "lah.tar.gz");
  const tar = spawnSync("tar", ["-czf", archive, "-C", stage, "lean-agent-harness-1.2.0"], { encoding: "utf8" });
  assert.strictEqual(tar.status, 0, tar.stderr);
  return {
    url: `file://${archive}`,
    sha256: crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex"),
  };
}

/** @param {string} home @param {Record<string,string>} env */
function runShDownload(home, env) {
  return spawnSync("bash", [path.join(PKG_ROOT, "install.sh"), "--local", "--all"], {
    cwd: home,
    env: { ...process.env, HOME: home, LAH_SOURCE: "", ...env },
    encoding: "utf8",
  });
}

test("install.sh installs a downloaded archive only when its SHA-256 matches", () => {
  const { url, sha256 } = packPayload();
  const good = tmpDir();
  const ok = runShDownload(good, { LAH_ARCHIVE_URL: url, LAH_SHA256: sha256 });
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.ok(fs.existsSync(path.join(good, "AGENTS.md")));

  const bad = tmpDir();
  const mismatch = runShDownload(bad, { LAH_ARCHIVE_URL: url, LAH_SHA256: "0".repeat(64) });
  assert.notStrictEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /Checksum SHA-256/);
  assert.strictEqual(fs.existsSync(path.join(bad, "AGENTS.md")), false, "nothing deployed on mismatch");
});

test("install.sh says when a download is installed without checksum verification", () => {
  const { url } = packPayload();
  const res = runShDownload(tmpDir(), { LAH_ARCHIVE_URL: url });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(res.stdout, /sin verificar el checksum/);
});

test("install.sh rejects a LAH_VERSION that is not a plain semver before downloading", () => {
  const res = runShDownload(tmpDir(), { LAH_VERSION: "1.2.0/../../x" });
  assert.strictEqual(res.status, 64);
  assert.match(res.stderr, /LAH_VERSION/);
});

test("AGENTS.md lets requests that need no file, code or command skip the engineering workflow", () => {
  assert.match(agentsMd, /\*\*Scope:\*\* .*no file, code or command.*direct answer/i);
});

test("GLOSSARY.md registers every LAH_ variable the installers read and the .bak.N backup naming", () => {
  const glossary = fs.readFileSync(path.join(PKG_ROOT, "GLOSSARY.md"), "utf8");
  const sources = ["install.sh", path.join("bin", "cli.js")]
    .map((file) => fs.readFileSync(path.join(PKG_ROOT, file), "utf8"))
    .join("\n");
  for (const name of new Set(sources.match(/\bLAH_[A-Z0-9_]+\b/g))) {
    assert.ok(glossary.includes(name), `${name} is missing from GLOSSARY.md`);
  }
  assert.match(glossary, /\.bak\.N/);
});

test("workflow skills never require a skill that --profile core omits", () => {
  const extras = fs
    .readFileSync(path.join(PKG_ROOT, "profile-extras.txt"), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.startsWith("#"));
  const skill = (name) => fs.readFileSync(path.join(PKG_ROOT, "skills", name, "SKILL.md"), "utf8");
  for (const line of skill("plan-flow").split("\n")) {
    for (const name of extras.filter((extra) => line.includes(`\`${extra}\``))) {
      assert.match(line, /if installed/i, `plan-flow names ${name} without marking it optional`);
    }
  }
  assert.match(skill("orchestrate"), /skip any that are not installed/i);
});

test("rollback only reverts files that were clean when the slice began", () => {
  assert.match(agentsMd, /Circuit Breaker:.*only files clean at slice start/);
  const orchestrate = fs.readFileSync(path.join(PKG_ROOT, "skills", "orchestrate", "SKILL.md"), "utf8");
  assert.match(orchestrate, /git status --short/);
  assert.match(orchestrate, /commit or stash/i);
});

test("review hashes the branch diff when the work is already committed, so the hash is never vacuous", () => {
  const review = fs.readFileSync(path.join(PKG_ROOT, "skills", "review-audit", "SKILL.md"), "utf8");
  assert.match(review, /git diff <base>\.\.\.HEAD/);
  assert.match(review, /empty/i, "review: say why git diff HEAD is not enough");
});

test("the dependency rule blocks new packages but allows installing the declared ones", () => {
  assert.match(agentsMd, /Dependencies:\*\* No new packages .*unless the approved plan lists them.*`npm ci`/);
});

/** The Pi guard's tool_call handler, captured through a fake extension API. */
function loadPiGuard() {
  const handlers = [];
  require("../guard/pi/lah-guard/index.js")({ on: (event, handler) => handlers.push({ event, handler }) });
  return handlers.find((entry) => entry.event === "tool_call").handler;
}

const NO_UI = { hasUI: false };
const confirmWith = (answer) => ({ hasUI: true, ui: { confirm: async () => answer } });

const GUARD_DENIED = [
  ["bash", { command: "cat .env" }],
  ["bash", { command: "cat config/.env.production" }],
  ["bash", { command: "grep KEY ~/.ssh/id_rsa" }],
  ["bash", { command: "ls && cat .env" }],
  ["read", { path: "/proj/.env" }],
  ["read", { path: "server.pem" }],
  ["write", { path: ".env.local" }],
  ["edit", { path: "/home/u/.ssh/config" }],
  ["read", { path: "/p/.ENV" }],
  ["bash", { command: "cat KEY.PEM" }],
];

const GUARD_ALLOWED = [
  ["bash", { command: "ls -la" }],
  ["bash", { command: "cat .env.example" }],
  ["bash", { command: "echo .env >> .gitignore" }],
  ["bash", { command: "git push origin main" }],
  ["bash", { command: "rm file.txt" }],
  ["read", { path: ".env.example" }],
  ["edit", { path: "src/app.js" }],
  ["grep", { pattern: "token" }],
];

const GUARD_ASKED = [
  "rm -rf build",
  "git reset --hard HEAD~1",
  "git push origin main --force",
  "ls && sudo make install",
  "FOO=1 rm -fr /tmp/x",
  "/bin/rm -rf build",
  "SUDO make install",
];

test("pi guard denies secret files outright, even when the user would confirm", async () => {
  const guard = loadPiGuard();
  for (const [tool, input] of GUARD_DENIED) {
    const result = await guard({ toolName: tool, input }, confirmWith(true));
    assert.strictEqual(result && result.block, true, `${tool} ${JSON.stringify(input)} must be denied`);
  }
});

test("pi guard lets ordinary calls through", async () => {
  const guard = loadPiGuard();
  for (const [tool, input] of GUARD_ALLOWED) {
    assert.strictEqual(await guard({ toolName: tool, input }, NO_UI), undefined, `${tool} ${JSON.stringify(input)}`);
  }
});

test("pi guard asks before destructive commands and blocks them when nobody can answer", async () => {
  const guard = loadPiGuard();
  for (const command of GUARD_ASKED) {
    const event = { toolName: "bash", input: { command } };
    const headless = await guard(event, NO_UI);
    assert.strictEqual(headless && headless.block, true, `${command}: blocked without a UI`);
    assert.match(headless.reason, /no UI/);
    const declined = await guard(event, confirmWith(false));
    assert.strictEqual(declined && declined.block, true, `${command}: blocked when declined`);
    assert.strictEqual(await guard(event, confirmWith(true)), undefined, `${command}: allowed when confirmed`);
  }
});

test("guard policy rules are well formed", () => {
  const policy = require("../guard/policy.json");
  assert.ok(policy.secrets.basenames.length > 0);
  for (const rule of policy.shell) {
    assert.ok(Array.isArray(rule.command) && rule.command.length > 0, "command tokens");
    assert.ok(["ask", "deny"].includes(rule.decision), `decision for ${rule.command.join(" ")}`);
    assert.match(rule.reason, /\S/, `reason for ${rule.command.join(" ")}`);
  }
});

test("the Codex rules file is generated from the policy and keeps the policy decisions", () => {
  const { renderCodex } = require("../guard/build.js");
  const policy = require("../guard/policy.json");
  const committed = fs.readFileSync(path.join(PKG_ROOT, "guard", "codex", "lah.rules"), "utf8");
  assert.strictEqual(committed, renderCodex(policy), "run `node guard/build.js` to regenerate guard/codex/lah.rules");
  assert.match(committed, /pattern = \["git", "push", "--force"\],\n\s+decision = "prompt"/);
  assert.match(committed, /pattern = \["sudo"\]/);
});

test("the Pi extension reads a copy of the policy that is identical to guard/policy.json", () => {
  const read = (...parts) => fs.readFileSync(path.join(PKG_ROOT, ...parts), "utf8");
  assert.strictEqual(read("guard", "pi", "lah-guard", "policy.json"), read("guard", "policy.json"), "run `node guard/build.js`");
});

test("the Pi extension and the Claude Code hook ship the shared matcher, identical to guard/core.js", () => {
  const read = (...parts) => fs.readFileSync(path.join(PKG_ROOT, ...parts), "utf8");
  for (const dir of [["pi", "lah-guard"], ["claude", "lah-guard"]]) {
    assert.strictEqual(read("guard", ...dir, "core.js"), read("guard", "core.js"), `run \`node guard/build.js\` (${dir.join("/")})`);
    assert.strictEqual(read("guard", ...dir, "policy.json"), read("guard", "policy.json"), `run \`node guard/build.js\` (${dir.join("/")})`);
  }
});

const CLAUDE_HOOK = path.join(PKG_ROOT, "guard", "claude", "lah-guard", "index.js");

/** @param {unknown} payload @returns {import("node:child_process").SpawnSyncReturns<string>} */
function runClaudeHook(payload) {
  return spawnSync(process.execPath, [CLAUDE_HOOK], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
  });
}

/** @param {string} toolName @param {Record<string, unknown>} toolInput */
function claudeVerdict(toolName, toolInput) {
  const res = runClaudeHook({ hook_event_name: "PreToolUse", tool_name: toolName, tool_input: toolInput });
  assert.strictEqual(res.status, 0, res.stderr);
  return res.stdout.trim() === "" ? undefined : JSON.parse(res.stdout).hookSpecificOutput;
}

const CLAUDE_DENIED = [
  ["Bash", { command: "cat .env" }],
  ["Bash", { command: "ls && cat config/.env.production" }],
  ["Bash", { command: "grep KEY ~/.ssh/id_rsa" }],
  ["Read", { file_path: "/proj/.env" }],
  ["Read", { file_path: "server.pem" }],
  ["Write", { file_path: ".env.local" }],
  ["Edit", { file_path: "/home/u/.ssh/config" }],
  ["MultiEdit", { file_path: "/proj/.env" }],
  ["NotebookEdit", { notebook_path: "/home/u/.ssh/nb.ipynb" }],
  ["Grep", { pattern: "KEY", path: "/proj/.env" }],
  ["Grep", { pattern: "KEY", glob: ".env" }],
  ["Read", { file_path: "/p/.ENV" }],
  ["Read", { file_path: "SERVER.PEM" }],
  ["Read", { file_path: "/home/u/.SSH/config" }],
  ["Bash", { command: "cat .Env.Local" }],
  ["Bash", { command: "CAT .ENV" }],
  ["Bash", { command: "/bin/cat .env" }],
  ["Bash", { command: "cat {.env,notes.txt}" }],
  ["Grep", { pattern: "KEY", glob: "*.{env,pem}" }],
  ["Bash", { command: "cat {$&,.env}" }],
];

const CLAUDE_ALLOWED = [
  ["Bash", { command: "ls -la" }],
  ["Bash", { command: "cat .env.example" }],
  ["Bash", { command: "git push origin main" }],
  ["Bash", { command: "rm file.txt" }],
  ["Read", { file_path: ".env.example" }],
  ["Edit", { file_path: "src/app.js" }],
  ["Grep", { pattern: "token" }],
  ["Grep", { pattern: "token", path: "src", glob: "*.js" }],
  ["Grep", { pattern: "KEY", path: ".env.example" }],
  ["Grep", { pattern: "token", glob: "*.{js,ts}" }],
  ["Bash", { command: "/bin/ls -la" }],
  ["Bash", { command: "cat src/{a,b}.js" }],
  ["Bash", { command: "cat {$&,notes.txt}" }],
];

test("claude hook denies secret files, with a reason, for every file tool and for shell readers", () => {
  for (const [tool, input] of CLAUDE_DENIED) {
    const verdict = claudeVerdict(tool, input);
    assert.ok(verdict, `${tool} ${JSON.stringify(input)} must be denied`);
    assert.strictEqual(verdict.hookEventName, "PreToolUse");
    assert.strictEqual(verdict.permissionDecision, "deny", `${tool} ${JSON.stringify(input)}`);
    assert.match(verdict.permissionDecisionReason, /AGENTS\.md/);
  }
});

test("claude hook stays silent on ordinary calls", () => {
  for (const [tool, input] of CLAUDE_ALLOWED) {
    assert.strictEqual(claudeVerdict(tool, input), undefined, `${tool} ${JSON.stringify(input)}`);
  }
});

test("claude hook asks, natively, before destructive commands", () => {
  for (const command of GUARD_ASKED) {
    const verdict = claudeVerdict("Bash", { command });
    assert.ok(verdict, `${command} must be asked`);
    assert.strictEqual(verdict.permissionDecision, "ask", command);
    assert.match(verdict.permissionDecisionReason, /confirmation|sudo/i, command);
  }
});

test("a brace pattern with too many variants is refused quickly instead of expanding exponentially", () => {
  const { createMatcher } = require("../guard/core.js");
  const matcher = createMatcher(require("../guard/policy.json"));
  const started = Date.now();
  assert.strictEqual(matcher.readsSecret(`cat ${"{a,b}".repeat(30)}`), true);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
  assert.strictEqual(matcher.readsSecret(`cat ${"{a,b}".repeat(4)}`), false, "a small expansion is still allowed");
});

test("claude hook fails safe: input it cannot read blocks the call instead of letting it through", () => {
  for (const garbage of ["", "not json", "[]", JSON.stringify({ tool_name: "Bash" })]) {
    const res = runClaudeHook(garbage);
    assert.strictEqual(res.status, 2, `exit code for ${JSON.stringify(garbage)}`);
    assert.match(res.stderr, /lah-guard/);
  }
});

const loadMatcher = () => require("../guard/core.js").createMatcher(require("../guard/policy.json"));

/** @param {string[]} commands @returns {string[]} the commands no policy rule catches */
const unasked = (commands) => commands.filter((command) => loadMatcher().ruleHit(command) === undefined);

/** @param {string[]} commands @returns {string[]} the commands some policy rule catches */
const asked = (commands) => commands.filter((command) => loadMatcher().ruleHit(command) !== undefined);

test("the guard sees a destructive command behind wrappers, substitutions, shells and git options", () => {
  assert.deepStrictEqual(
    unasked([
      'bash -c "rm -rf x"',
      "sh -ec 'git reset --hard'",
      'eval "rm -rf x"',
      "env sudo ls",
      "echo $(rm -rf x)",
      'echo "$(rm -rf x)"',
      "echo `rm -rf x`",
      "(rm -rf x)",
      "if true; then rm -rf x; fi",
      "sleep 1 & rm -rf x",
      "git -C repo reset --hard",
      "git --no-pager -c a.b=c push --force",
      "ls | xargs rm -rf",
      "timeout -s KILL 5 rm -rf x",
    ]),
    [],
  );
});

test("quoted prose handed only to commands that read or print it asks nothing", () => {
  assert.deepStrictEqual(
    asked([
      'echo "a; rm -rf x"',
      'grep -r "foo|sudo rm" src',
      'git commit -m "drop rm -rf; sudo gone"',
      "ls # ; rm -rf x",
    ]),
    [],
  );
});

test("quoted text that something else can run is still asked about", () => {
  assert.deepStrictEqual(
    unasked([
      'ssh host "ls; rm -rf x"',
      'watch "ls; rm -rf x"',
      'echo "ls; rm -rf x" | sh',
      'echo "ls; rm -rf x" > s.sh && ./s.sh',
      'git -c alias.commit="!sh" commit -m "x; rm -rf y"',
    ]),
    [],
  );
});

test("a heredoc fed to a shell is checked", () => {
  assert.deepStrictEqual(
    unasked(["bash <<EOF\nrm -rf x\nEOF", "bash <<'EOF'\n(rm -rf x)\nEOF", "cat <<EOF\n$(rm -rf x)\nEOF", "cat <<EOF | sh\nrm -rf x\nEOF"]),
    [],
  );
});

test("syntax the parser does not model never silences the plain split", () => {
  assert.deepStrictEqual(
    unasked([
      "echo ${x// #}; rm -rf x",
      "echo ${x:- #}; rm -rf x",
      "echo $'\\'' ; rm -rf x ; echo \\'",
      "echo $[1<<2]\nrm -rf x\n2]",
      "ls ${a[1<<2]}\nrm -rf x\n2]}",
      "cat <<$'EOF'\nEOF\nrm -rf x\n$EOF",
      "cat <<EOF\nEO\\\nF\nrm -rf x\nEOF",
      "cat <<EOF > notes.md\nrm -rf x\nEOF",
      "echo 'true; rm -rf x' > .git/hooks/pre-commit && git commit -m wip",
      "echo 'a; rm -rf x' >> ~/.zshrc",
    ]),
    [],
  );
});

test("commands that can execute their arguments are never treated as text", () => {
  assert.deepStrictEqual(
    unasked([
      "git grep --open-files-in-pager='sh -c \"true; rm -rf x\"' foo",
      "git grep -O'true; rm -rf x #' foo",
      "rg --pre=sh 'a; rm -rf x' f",
      "printf -v 'a[$(true; rm -rf x)0]' y",
      "test -v 'a[$(true; rm -rf x)0]'",
      "./echo 'a; rm -rf x'",
      "git log --output=.git/hooks/pre-commit --format='x; rm -rf y' && git commit -m wip",
    ]),
    [],
  );
});

test("a long shell option is checked in linear time", () => {
  const started = Date.now();
  loadMatcher().ruleHit(`bash -${"c".repeat(200_000)}1`);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
});

test("a path of a hundred thousand parent directories is judged quickly and asks", () => {
  const started = Date.now();
  const rule = loadMatcher().ruleHit(`git checkout ${"../".repeat(100_000)}`);
  assert.strictEqual(rule?.decision, "ask");
  assert.ok(Date.now() - started < 300, `took ${Date.now() - started} ms`);
});

test("a command the guard cannot parse is checked at least as strictly as a plain split", () => {
  assert.deepStrictEqual(unasked(['echo "a; rm -rf x', "echo 'a\nrm -rf x"]), []);
});

test("nesting past the parse limit asks instead of passing", () => {
  let command = "ls";
  for (let level = 0; level < 8; level++) command = `bash -c ${JSON.stringify(command)}`;
  assert.strictEqual(loadMatcher().ruleHit(command)?.decision, "ask");
});

test("very large commands are checked quickly", () => {
  const started = Date.now();
  for (const unit of ["env ", "$(", "a; ", "<<a\n", "`", "( "]) {
    const command = unit.repeat(Math.ceil(100_000 / unit.length));
    loadMatcher().ruleHit(command);
    loadMatcher().readsSecret(command);
  }
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test("the guard treats .netrc, PKCS#12 bundles, AWS credentials and the GitHub CLI hosts file as secrets", () => {
  const matcher = loadMatcher();
  const secrets = [
    ".netrc",
    "/home/u/.netrc",
    "cert.p12",
    "a/b/KEY.PFX",
    "~/.aws/credentials",
    ".aws/credentials",
    "/home/u/.AWS/Credentials",
    "~/.aws/{config,credentials}",
    "~/.config/gh/hosts.yml",
    "~/.aws//credentials",
    "~/.aws/./credentials",
    "~/.aws/x/../credentials",
    "~/.config/gh//hosts.yml",
    "~/.netrc.bak",
    ".netrc.old",
  ];
  assert.deepStrictEqual(secrets.filter((name) => !matcher.isSecretPath(name)), []);
  const plain = [".aws/config", "src/credentials.ts", "credentials", "hosts.yml", "gh/hosts.yml", "src/.aws/credentials.ts", "my.netrc.md", ".env.example"];
  assert.deepStrictEqual(plain.filter((name) => matcher.isSecretPath(name)), []);
  const readers = ["cat ~/.aws/credentials", "grep token ~/.config/gh/hosts.yml", "cat .netrc", "cat ~/.aws/{config,credentials}", "head cert.p12", "cat ~/.aws//credentials", "cat ~/.aws/x/../credentials", "cat ~/.netrc.bak"];
  assert.deepStrictEqual(readers.filter((command) => !matcher.readsSecret(command)), []);
});

test("a policy without secret paths still loads and keeps denying the secret names", () => {
  const policy = JSON.parse(JSON.stringify(require("../guard/policy.json")));
  delete policy.secrets.paths;
  const matcher = require("../guard/core.js").createMatcher(policy);
  assert.strictEqual(matcher.isSecretPath(".env"), true);
  assert.strictEqual(matcher.isSecretPath("~/.aws/credentials"), false);
});

test("the guard denies a secret read behind a wrapper, a substitution or a shell", () => {
  const readers = ["sudo cat .env", 'echo "$(cat .env)"', 'bash -c "cat .env"', "if true; then cat .env; fi"];
  assert.deepStrictEqual(readers.filter((command) => !loadMatcher().readsSecret(command)), []);
});

test("the guard asks before the other ways of destroying files and history", () => {
  assert.deepStrictEqual(
    unasked([
      "rm -rvf x",
      "git push origin +main",
      "git push --force-with-lease",
      "git push --force-with-lease=main origin",
      "git push -fu origin main",
      "git clean -fd",
      "git branch -D x",
      "git checkout -- .",
      "git checkout .",
      "git restore .",
      "git restore --staged --worktree .",
      "git stash drop",
      "git stash clear",
      "find . -delete",
      "find . -name node_modules -exec rm -rf {} +",
      "find . -exec sh -c 'git reset --hard' \;",
    ]),
    [],
  );
});

test("the safe forms of those commands ask nothing", () => {
  assert.deepStrictEqual(
    asked([
      "rm -f x",
      "rm -- -r",
      "git clean -n",
      "git branch -d x",
      "git checkout -- a.js",
      "git restore --staged a.js",
      "git restore --staged .",
      "git stash pop",
      "find . -name x",
      "find . -exec grep -r y {} \;",
    ]),
    [],
  );
});

test("the guard asks before SQL that drops, truncates or deletes without a WHERE", () => {
  assert.deepStrictEqual(
    unasked([
      "dropdb app",
      'psql -c "DROP TABLE users"',
      'psql --command="drop schema public cascade"',
      'mysql -e "TRUNCATE users"',
      'mysql -e"TRUNCATE TABLE users"',
      'sqlite3 a.db "DELETE FROM users"',
      'psql -c "BEGIN; DELETE FROM users; COMMIT"',
      'psql -c "DELETE FROM users WHERE 1=1"',
      'psql -c "WITH x AS (SELECT 1) DELETE FROM users"',
      'sudo -u postgres psql -c "DROP DATABASE app"',
      "bash -c \"psql -c 'DROP TABLE users'\"",
      'echo "DROP TABLE x" | psql',
      "psql <<EOF\nDROP TABLE x;\nEOF",
      "cat <<EOF | mariadb\nDELETE FROM users;\nEOF",
      'psql <<< "DROP TABLE x"',
    ]),
    [],
  );
});

test("a delete without a plain WHERE asks however the SQL or the client is written", () => {
  assert.deepStrictEqual(
    unasked([
      'mysql -e "DELETE /* all */ FROM users" app',
      "psql <<EOF\nDELETE -- purge\nFROM users;\nEOF",
      'mysql app -e "DELETE QUICK FROM users"',
      'mysql app -e "DELETE u FROM users u"',
      'mysql app -e "DELETE FROM users # where clause later"',
      "mysql -e \"insert into t values('it\\'s'); delete from x\"",
      'docker exec -i pg psql -U postgres -c "DELETE FROM users"',
      'echo "DELETE FROM users" | docker exec -i pg psql',
      "ssh prod 'psql -c \"DELETE FROM users\"'",
      'time psql -c "DELETE FROM users"',
      "psql -Atc'delete from x'",
      'psql -c "WITH gone AS (DELETE FROM users RETURNING *) SELECT count(*) FROM gone WHERE id > 0"',
      'psql -c "DELETE FROM users WHERE (1=1)"',
      'psql -c "DELETE FROM users WHERE id=1 OR 1=1"',
      'psql -c "DELETE FROM users WHERE id=id"',
      'psql -c "DELETE FROM a WHERE id=1; DELETE FROM b"',
      'SQL="DELETE FROM users"; psql -c "$SQL"',
    ]),
    [],
  );
});

test("a delete asks unless every condition is an equality, and quotes cannot hide the verb or the client", () => {
  assert.deepStrictEqual(
    unasked([
      'psql -c "DELETE FROM t WHERE id>0"',
      'psql -c "DELETE FROM t WHERE id>=0"',
      'mysql -e "DELETE FROM t WHERE id<>0"',
      'psql -c "DELETE FROM t WHERE id!=0"',
      "psql -c \"DELETE FROM t WHERE name<>'zzz'\"",
      "psql -c \"DELETE FROM public.users WHERE name='a' AND age > 3;\"",
      'psql -c "DEL""ETE FROM users"',
      'psql -c "DR""OP TABLE x"',
      '"p"sql -c "DROP TABLE x"',
    ]),
    [],
  );
  assert.deepStrictEqual(asked(['psql -c "DELETE FROM users WHERE id=1" app', 'psql -c "DELETE FROM users WHERE id=1 AND name=\'a\'"']), []);
});

test("the guard asks before the other git forms that rewrite a remote, force-delete a branch or discard work", () => {
  assert.deepStrictEqual(
    unasked([
      "git push origin :main",
      "git push --delete origin main",
      "git push -d origin x",
      "git push --mirror",
      "git push origin HEAD:+main",
      "git branch --delete --force x",
      "git branch -fd x",
      "git branch -d -f x",
      "git checkout -f",
      "git checkout --force x",
      "git checkout -- ./",
      "git restore ./",
      "git checkout ././",
      "git checkout ./.",
      "git restore ./.",
      "git restore -s HEAD ./.",
      "git checkout ..",
      "git restore ../",
      "git restore ../..",
      "git checkout src/..",
      "git checkout :/.",
      "git restore :/.",
      "git restore :/./",
      'git checkout ":(top)."',
      'git restore ":(top)"',
      "git restore :",
      "git restore ':!x'",
      "git restore ':^x'",
      'git restore ":(exclude)x"',
      "git checkout -- ':!x'",
      "git restore ':/*'",
      "git restore ':(top)*'",
      "git restore :/src/a.js",
      "git restore -- --staged .",
      "git switch -f x",
      "git switch --discard-changes x",
    ]),
    [],
  );
  assert.deepStrictEqual(
    asked([
      "git push origin main",
      "git push origin main:main",
      "git push origin 'a+b'",
      "git push --set-upstream origin x",
      "git branch --delete x",
      "git branch -f x",
      "git restore ../src/a.js",
      "git checkout ./a.js",
      "git restore src/",
      "git restore .gitignore",
      "git checkout ..foo",
      "git checkout main",
      "git switch main",
    ]),
    [],
  );
});

test("a drop or truncate asks behind comments, meta-commands and attached flags", () => {
  assert.deepStrictEqual(
    unasked([
      "psql <<'EOF'\n-- remove old table\nDROP TABLE old;\nEOF",
      "psql -c '/* cleanup */ DROP TABLE x'",
      "sqlite3 app.db <<EOF\n.bail on\nDROP TABLE users;\nEOF",
      "printf 'BEGIN;\\nDROP TABLE users;\\n' | psql",
      'mysql -BNe"DROP TABLE users" app',
      'psql -c "DROP OWNED BY bob"',
    ]),
    [],
  );
});

test("a plain delete with a WHERE, other SQL and plain text ask nothing", () => {
  assert.deepStrictEqual(
    asked([
      'psql -c "DELETE FROM users WHERE id=1"',
      "psql -c \"DELETE FROM public.users WHERE name='a' AND age = 3;\"",
      "sqlite3 a.db <<EOF\nDELETE FROM users WHERE id = 7;\nEOF",
      'psql -c "SELECT 1"',
      "psql -f seed.sql",
      'grep -r "DROP TABLE" .',
      'echo "DROP TABLE x"',
      'git commit -m "psql: DROP TABLE is asked"',
      "kubectl delete pod web",
    ]),
    [],
  );
});

test("destructive SQL is looked for in linear time", () => {
  const started = Date.now();
  const matcher = loadMatcher();
  for (const unit of ["DELETE FROM a WHERE a=1 AND ", "DELETE FROM a WHERE a='", "DELETE "]) matcher.ruleHit(`psql -c "${unit.repeat(20_000)}"`);
  matcher.ruleHit(`psql -c "DELETE FROM a WHERE a=1${" ".repeat(200_000)}x"`);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test("Codex and OpenCode are never given a broader rule than the policy states", () => {
  const { renderCodex, renderOpenCode } = require("../guard/build.js");
  const policy = require("../guard/policy.json");
  const bash = Object.keys(renderOpenCode(policy).permission.bash);
  for (const command of ["git push", "git clean", "git branch", "git checkout", "git restore", "git stash", "find", "psql", "mysql", "sqlite3"]) {
    assert.ok(!bash.includes(command) && !bash.includes(`${command} *`), `OpenCode: bare ${command}`);
    const pattern = command.split(" ").map((token) => JSON.stringify(token)).join(", ");
    assert.ok(!renderCodex(policy).includes(`pattern = [${pattern}],`), `Codex: bare ${command}`);
  }
  assert.ok(!bash.some((shape) => shape.startsWith("git restore")), "git restore needs an exception these patterns cannot express");
  for (const shape of ["git stash drop", "dropdb *", "find * -delete", "git push * --force-with-lease"]) assert.ok(bash.includes(shape), shape);
});

/** @param {string[]} args @param {string} home */
function runCliGuard(args, home) {
  return spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "cli.js"), ...args], {
    cwd: home,
    env: { ...process.env, LAH_FAKE_HOME: home, LAH_FAKE_CWD: home },
    encoding: "utf8",
  });
}

const GUARD_FILES = [
  [".pi", "agent", "extensions", "lah-guard", "index.js"],
  [".pi", "agent", "extensions", "lah-guard", "policy.json"],
  [".codex", "rules", "lah.rules"],
  [".claude", "hooks", "lah-guard", "index.js"],
  [".claude", "hooks", "lah-guard", "core.js"],
  [".claude", "hooks", "lah-guard", "policy.json"],
  [".claude", "settings.json"],
  [".config", "opencode", "opencode.json"],
];

test("--global --guard deploys the Pi extension, the Codex rules and the Claude Code hook; without it nothing is deployed", () => {
  const plain = tmpDir();
  assert.strictEqual(runCliGuard(["--global"], plain).status, 0);
  for (const file of GUARD_FILES) assert.strictEqual(fs.existsSync(path.join(plain, ...file)), false, `${file.join("/")} without --guard`);

  const guarded = tmpDir();
  const res = runCliGuard(["--global", "--guard"], guarded);
  assert.strictEqual(res.status, 0, res.stderr);
  for (const file of GUARD_FILES) assert.ok(fs.existsSync(path.join(guarded, ...file)), `${file.join("/")} with --guard`);
  assert.deepStrictEqual(
    fs.readFileSync(path.join(guarded, ".pi", "agent", "extensions", "lah-guard", "policy.json"), "utf8"),
    fs.readFileSync(path.join(PKG_ROOT, "guard", "policy.json"), "utf8"),
  );
});

const CLAUDE_HOOK_COMMAND = 'node "$HOME/.claude/hooks/lah-guard/index.js"';

/** @param {string} home @returns {any} */
const readClaudeSettings = (home) => JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));

/** @param {any} settings @returns {number} how many PreToolUse entries run the lah guard */
const lahEntries = (settings) =>
  (settings.hooks?.PreToolUse ?? []).filter((entry) => entry.hooks.some((hook) => hook.command === CLAUDE_HOOK_COMMAND)).length;

test("--global --guard registers the hook in a fresh ~/.claude/settings.json and the installed hook works", () => {
  const home = tmpDir();
  assert.strictEqual(runCliGuard(["--global", "--guard"], home).status, 0);
  const settings = readClaudeSettings(home);
  assert.strictEqual(lahEntries(settings), 1);
  assert.strictEqual(settings.hooks.PreToolUse[0].matcher, "Read|Edit|Write|MultiEdit|NotebookEdit|Grep|Bash");
  const res = spawnSync(process.execPath, [path.join(home, ".claude", "hooks", "lah-guard", "index.js")], {
    input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: ".env" } }),
    encoding: "utf8",
  });
  assert.strictEqual(JSON.parse(res.stdout).hookSpecificOutput.permissionDecision, "deny");
});

test("--guard merges into an existing settings.json: keeps everything, backs it up, and is idempotent", () => {
  const home = tmpDir();
  const settingsPath = path.join(home, ".claude", "settings.json");
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  const original = {
    model: "opus",
    permissions: { allow: ["Bash(npm test)"] },
    hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] }], Stop: [{ hooks: [] }] },
  };
  fs.writeFileSync(settingsPath, JSON.stringify(original, null, 2));

  assert.strictEqual(runCliGuard(["--global", "--guard"], home).status, 0);
  const merged = readClaudeSettings(home);
  assert.strictEqual(merged.model, "opus");
  assert.deepStrictEqual(merged.permissions, original.permissions);
  assert.deepStrictEqual(merged.hooks.Stop, original.hooks.Stop);
  assert.deepStrictEqual(merged.hooks.PreToolUse[0], original.hooks.PreToolUse[0]);
  assert.strictEqual(lahEntries(merged), 1);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(`${settingsPath}.bak`, "utf8")), original);

  const before = fs.readFileSync(settingsPath, "utf8");
  assert.strictEqual(runCliGuard(["--global", "--guard"], home).status, 0);
  assert.strictEqual(fs.readFileSync(settingsPath, "utf8"), before, "second run must not change settings.json");
  assert.strictEqual(fs.existsSync(`${settingsPath}.bak.1`), false, "second run must not create another backup");
});

test("--guard refuses a settings.json that is valid JSON but not an object, with a clear message", () => {
  for (const content of ["null", "[]", "42"]) {
    const home = tmpDir();
    const settingsPath = path.join(home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, content);
    const res = runCliGuard(["--global", "--guard"], home);
    assert.strictEqual(res.status, 1, content);
    assert.match(res.stderr, /settings\.json is not a JSON object/, content);
    assert.strictEqual(fs.readFileSync(settingsPath, "utf8"), content);
    assert.strictEqual(fs.existsSync(`${settingsPath}.bak`), false, content);
  }
});

test("--guard refuses to touch a settings.json that is not valid JSON", () => {
  const home = tmpDir();
  const settingsPath = path.join(home, ".claude", "settings.json");
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, "{ not json");
  const res = runCliGuard(["--global", "--guard"], home);
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /settings\.json/);
  assert.strictEqual(fs.readFileSync(settingsPath, "utf8"), "{ not json");
  assert.strictEqual(fs.existsSync(`${settingsPath}.bak`), false);
});

test("the OpenCode permissions are rendered from the policy: secrets denied with the example allowed last, commands asked in every flag position", () => {
  const { renderOpenCode } = require("../guard/build.js");
  const { permission } = renderOpenCode(require("../guard/policy.json"));
  assert.deepStrictEqual(Object.keys(permission), ["read", "edit", "bash"]);
  for (const tool of ["read", "edit"]) {
    const rules = permission[tool];
    for (const pattern of ["*.env", "*.env.*", "*.pem", "*.key", "*id_rsa", "*/.ssh/*"]) {
      assert.strictEqual(rules[pattern], "deny", `${tool} ${pattern}`);
    }
    for (const pattern of ["*.netrc", "*.p12", "*.pfx", "*/.aws/credentials", "*/.config/gh/hosts.yml"]) {
      assert.strictEqual(rules[pattern], "deny", `${tool} ${pattern}`);
    }
    assert.strictEqual(rules["*.env.example"], "allow");
    const order = Object.keys(rules);
    assert.ok(order.indexOf("*.env.example") > order.indexOf("*.env.*"), "the last matching rule wins, so the exception goes after the denies");
  }
  assert.deepStrictEqual(permission.edit, permission.read);
  for (const pattern of ["rm -rf *", "rm * -r", "rm * -r *", "git reset --hard", "git reset --hard *", "git push --force", "git push * --force", "sudo", "sudo *"]) {
    assert.strictEqual(permission.bash[pattern], "ask", pattern);
  }
  assert.ok(Object.values(permission.bash).every((decision) => decision === "ask" || decision === "deny"));
});

test("the committed OpenCode permission file is generated from the policy", () => {
  const { renderOpenCode } = require("../guard/build.js");
  const committed = fs.readFileSync(path.join(PKG_ROOT, "guard", "opencode", "permission.json"), "utf8");
  assert.strictEqual(committed, `${JSON.stringify(renderOpenCode(require("../guard/policy.json")), null, 2)}\n`, "run `node guard/build.js`");
});

/** @param {string} home @returns {string} */
const opencodeConfigPath = (home) => path.join(home, ".config", "opencode", "opencode.json");

/** @param {string} home @param {unknown} content */
function writeOpencodeConfig(home, content) {
  fs.mkdirSync(path.dirname(opencodeConfigPath(home)), { recursive: true });
  fs.writeFileSync(opencodeConfigPath(home), typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

test("--global --guard creates ~/.config/opencode/opencode.json with the permissions", () => {
  const home = tmpDir();
  assert.strictEqual(runCliGuard(["--global", "--guard"], home).status, 0);
  const { permission } = JSON.parse(fs.readFileSync(opencodeConfigPath(home), "utf8"));
  assert.strictEqual(permission.read["*.env"], "deny");
  assert.strictEqual(permission.bash["rm -rf *"], "ask");
});

test("--guard merges the OpenCode permissions: keeps the user's rules, ours win, a text permission becomes an object", () => {
  const home = tmpDir();
  const original = {
    model: "anthropic/x",
    permission: { "*": "ask", bash: { "npm *": "allow", "git push --force": "allow", "git *": "allow" }, read: "allow" },
  };
  writeOpencodeConfig(home, original);
  assert.strictEqual(runCliGuard(["--global", "--guard"], home).status, 0);
  const merged = JSON.parse(fs.readFileSync(opencodeConfigPath(home), "utf8"));
  assert.strictEqual(merged.model, "anthropic/x");
  assert.strictEqual(merged.permission["*"], "ask");
  assert.strictEqual(merged.permission.bash["npm *"], "allow");
  const order = Object.keys(merged.permission.bash);
  assert.strictEqual(merged.permission.bash["git push --force"], "ask", "our rule replaces the user's allow");
  assert.ok(order.indexOf("git push --force") > order.indexOf("git *"), "ours come last so they win");
  assert.strictEqual(merged.permission.read["*"], "allow", "read: \"allow\" becomes {\"*\": \"allow\"}");
  assert.strictEqual(merged.permission.read["*.env"], "deny");
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(`${opencodeConfigPath(home)}.bak`, "utf8")), original);

  const before = fs.readFileSync(opencodeConfigPath(home), "utf8");
  assert.strictEqual(runCliGuard(["--global", "--guard"], home).status, 0);
  assert.strictEqual(fs.readFileSync(opencodeConfigPath(home), "utf8"), before, "second run must not change opencode.json");
  assert.strictEqual(fs.existsSync(`${opencodeConfigPath(home)}.bak.1`), false, "second run must not create another backup");
});

test("--guard refuses an opencode.json that is not a valid JSON object, and leaves it untouched", () => {
  for (const content of ["{ not json", "[]", "null"]) {
    const home = tmpDir();
    writeOpencodeConfig(home, content);
    const res = runCliGuard(["--global", "--guard"], home);
    assert.strictEqual(res.status, 1, content);
    assert.match(res.stderr, /opencode\.json/, content);
    assert.strictEqual(fs.readFileSync(opencodeConfigPath(home), "utf8"), content);
    assert.strictEqual(fs.existsSync(`${opencodeConfigPath(home)}.bak`), false, content);
  }
});

test("--guard without --global is rejected: project extensions only load after the project is trusted", () => {
  const cli = runCliGuard(["--guard"], tmpDir());
  assert.strictEqual(cli.status, 1);
  assert.match(cli.stderr, /--guard requiere --global/);
  const sh = spawnSync("bash", [path.join(PKG_ROOT, "install.sh"), "--local", "--all", "--guard"], {
    cwd: tmpDir(),
    env: { ...process.env, LAH_SOURCE: PKG_ROOT },
    encoding: "utf8",
  });
  assert.strictEqual(sh.status, 1);
  assert.match(sh.stderr, /--guard requiere --global/);
});

/** @param {string[]} seeded folders that exist before the install @returns {string} */
function seeded(...seeded) {
  const root = tmpDir();
  for (const dir of seeded) fs.mkdirSync(path.join(root, dir), { recursive: true });
  return root;
}

/** @param {string} root @param {string[]} rels @returns {string[]} the rels that exist under root */
const present = (root, rels) => rels.filter((rel) => fs.existsSync(path.join(root, rel)));

const GLOBAL_PROBES = [".claude/skills", ".agents/skills", ".pi/agent/AGENTS.md", ".codex/AGENTS.md", ".copilot/copilot-instructions.md", ".config/opencode/AGENTS.md", ".commandcode/skills"];

const AUTO_GLOBAL = [
  [".claude", [".claude/skills"]],
  [".commandcode", [".commandcode/skills"]],
  [".pi", [".agents/skills", ".pi/agent/AGENTS.md"]],
  [".codex", [".agents/skills", ".codex/AGENTS.md"]],
  [".copilot", [".agents/skills", ".copilot/copilot-instructions.md"]],
  [".config/opencode", [".agents/skills", ".config/opencode/AGENTS.md"]],
  [".agents", [".agents/skills"]],
];

for (const [dir, expected] of AUTO_GLOBAL) {
  test(`--global --auto with only ${dir} installs only its targets`, () => {
    const home = seeded(dir);
    const res = runCliGuard(["--global", "--auto"], home);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.deepStrictEqual(present(home, GLOBAL_PROBES), expected);
  });
}

const LOCAL_PROBES = [".claude/skills", ".agents/skills", ".opencode/commands", ".commandcode/skills"];

const AUTO_LOCAL = [
  [".claude", [".claude/skills"]],
  [".commandcode", [".commandcode/skills"]],
  [".opencode", [".agents/skills", ".opencode/commands"]],
  ...[".pi", ".codex", ".github", ".cursor", ".agents"].map((dir) => [dir, [".agents/skills"]]),
];

for (const [dir, expected] of AUTO_LOCAL) {
  test(`--local --auto with only ${dir} installs only its targets and the root files`, () => {
    const cwd = seeded(dir);
    const res = runCliGuard(["--local", "--auto"], cwd);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.deepStrictEqual(present(cwd, LOCAL_PROBES), expected);
    assert.ok(fs.existsSync(path.join(cwd, "AGENTS.md")), "root instructions always install");
  });
}

test("--auto with nothing detected installs every target, like --all", () => {
  const auto = tmpDir();
  const all = tmpDir();
  assert.strictEqual(runCliGuard(["--global", "--auto"], auto).status, 0);
  assert.strictEqual(runCliGuard(["--global", "--all"], all).status, 0);
  assert.deepStrictEqual(present(auto, GLOBAL_PROBES), GLOBAL_PROBES);
  assert.deepStrictEqual(snapshot(auto), snapshot(all));
});

test("--all and --auto together are a usage error and deploy nothing", () => {
  const home = tmpDir();
  const res = runCliGuard(["--global", "--all", "--auto"], home);
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /--all.*--auto/);
  assert.deepStrictEqual(fs.readdirSync(home), []);
});

test("--guard and --memory-hook add their targets whatever --auto detects", () => {
  const home = seeded(".codex");
  const res = runCliGuard(["--global", "--auto", "--guard", "--memory-hook"], home);
  assert.strictEqual(res.status, 0, res.stderr);
  for (const file of GUARD_FILES) assert.ok(fs.existsSync(path.join(home, ...file)), file.join("/"));
  assert.ok(fs.existsSync(path.join(home, ".claude", "hooks", "lah-memory", "memory-stop.js")));
  assert.ok(fs.existsSync(path.join(home, ".claude", "skills", "memory", "scripts", "mem.js")));
});

const INSTALL_SH = path.join(PKG_ROOT, "install.sh");

/** A PATH whose `node` reports the given version and prints the arguments it was given. */
function fakeNodePath(version) {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "node"),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${version}; exit 0; fi\nshift\nfor a in "$@"; do printf '[%s]' "$a"; done\nexit "\${FAKE_EXIT:-0}"\n`,
    { mode: 0o755 },
  );
  return `${dir}:/usr/bin:/bin`;
}

/** @param {string[]} args @param {Record<string,string>} env */
function runShFake(args, env) {
  return spawnSync("/bin/bash", [INSTALL_SH, ...args], {
    cwd: tmpDir(),
    env: { ...process.env, PATH: fakeNodePath("v24.0.0"), LAH_SOURCE: PKG_ROOT, ...env },
    encoding: "utf8",
  });
}

const WRAPPER_ARGS = [
  [[], "[--auto][--global]"],
  [["--local"], "[--auto][--local]"],
  [["-g", "--all"], "[-g][--all]"],
  [["--profile", "core"], "[--auto][--global][--profile][core]"],
  [["--profile", "daily-core"], "[--auto][--global][--profile][daily-core]"],
  [["--guard"], "[--auto][--guard]"],
  [["--memory-hook"], "[--auto][--memory-hook]"],
  [["--global", "--auto", "two words", ""], "[--global][--auto][two words][]"],
];

for (const [args, expected] of WRAPPER_ARGS) {
  test(`install.sh ${JSON.stringify(args)} hands cli.js ${expected}`, () => {
    const res = runShFake(args, {});
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(res.stdout.endsWith(expected), res.stdout);
  });
}

test("install.sh exits with the exit code of cli.js", () => {
  assert.strictEqual(runShFake([], { FAKE_EXIT: "7" }).status, 7);
});

test("install.sh is a thin wrapper: at most 80 lines and no deployment logic", () => {
  const text = fs.readFileSync(INSTALL_SH, "utf8");
  assert.ok(text.trimEnd().split("\n").length <= 80, "install.sh exceeds 80 lines");
  assert.doesNotMatch(text, /manifest\.tsv/);
});

for (const [label, PATH] of [["no node", () => "/nonexistent"], ["node 22", () => fakeNodePath("v22.19.0")]]) {
  test(`install.sh with ${label} exits 1, asks for Node 24 and deploys nothing`, () => {
    const home = tmpDir();
    const res = spawnSync("/bin/bash", [INSTALL_SH, "--global"], {
      cwd: home,
      env: { PATH: PATH(), HOME: home, LAH_SOURCE: PKG_ROOT },
      encoding: "utf8",
    });
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /Node\.js 24/);
    assert.deepStrictEqual(fs.readdirSync(home), []);
  });
}

test("install.sh deploys nothing from a corrupt archive", () => {
  const archive = path.join(tmpDir(), "bad.tar.gz");
  fs.writeFileSync(archive, "not a tarball");
  const home = tmpDir();
  const res = runShDownload(home, { LAH_ARCHIVE_URL: `file://${archive}` });
  assert.notStrictEqual(res.status, 0);
  assert.deepStrictEqual(fs.readdirSync(home), []);
});

test("install.sh runs the own installer of a pinned release whose cli.js predates --auto", () => {
  const payload = tmpDir();
  fs.mkdirSync(path.join(payload, "bin"));
  fs.writeFileSync(path.join(payload, "bin", "cli.js"), "process.exit(9);\n");
  fs.writeFileSync(path.join(payload, "install.sh"), 'printf "old:%s" "$*"; exit 3\n');
  const res = spawnSync("/bin/bash", [INSTALL_SH, "--local"], {
    cwd: tmpDir(),
    env: { ...process.env, LAH_SOURCE: payload },
    encoding: "utf8",
  });
  assert.strictEqual(res.status, 3, res.stderr);
  assert.ok(res.stdout.endsWith("old:--local"), res.stdout);
});

test("install.sh fails once, without recursing, on a source with no bin/cli.js", () => {
  const payload = tmpDir();
  fs.copyFileSync(INSTALL_SH, path.join(payload, "install.sh"));
  const res = spawnSync("/bin/bash", [path.join(payload, "install.sh")], {
    cwd: tmpDir(),
    env: { ...process.env, PATH: fakeNodePath("v24.0.0"), LAH_SOURCE: payload },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.strictEqual(res.status, 1, res.signal ?? res.stderr.slice(-500));
  assert.match(res.stderr, /bin\/cli\.js/);
});

test("--auto reports a marker folder that is a symlink loop and still installs the others", () => {
  const home = tmpDir();
  fs.mkdirSync(path.join(home, ".codex"));
  fs.symlinkSync(".claude", path.join(home, ".claude"));
  const res = runCliGuard(["--global", "--auto"], home);
  assert.strictEqual(res.status, 1, res.stderr);
  assert.match(res.stderr, /Claude Code: ELOOP/);
  assert.doesNotMatch(res.stderr, /^\s+at /m);
  assert.ok(fs.existsSync(path.join(home, ".codex", "AGENTS.md")));
});

test("every source the manifest deploys ships in the npm tarball", () => {
  const { files } = require("../package.json");
  const sources = new Set(parseManifest(fs.readFileSync(path.join(PKG_ROOT, "manifest.tsv"), "utf8")).map((row) => row.entry.src));
  for (const src of sources) {
    const shipped = files.some((entry) => entry === src || (entry.endsWith("/") && `${src}/`.startsWith(entry)));
    assert.ok(shipped, `${src} is deployed by manifest.tsv but missing from package.json "files"`);
  }
});

test("memory skill documents the script commands, the database as source of truth and its safety rules", () => {
  const text = fs.readFileSync(path.join(PKG_ROOT, "skills", "memory", "SKILL.md"), "utf8");
  assert.doesNotMatch(text, /^disable-model-invocation: true$/m, "recall must be model-invocable");
  for (const command of ["context", "search", "save", "rebuild"]) {
    assert.match(text, new RegExp(`\\\`${command}[ \\\`]`), `documents ${command}`);
  }
  assert.match(text, /node <directory of this SKILL\.md>\/scripts\/mem\.js/, "points at the script next to SKILL.md");
  assert.doesNotMatch(text, /node scripts\/mem\.js/, "a bare relative path fails in every deployed layout");
  assert.match(text, /memory\.db/, "names the database");
  assert.match(text, /source of truth/i, "database is the source of truth");
  assert.match(text, /--evidence/, "evidence is mandatory on save");
  assert.match(text, /checkpoint/i, "long-conversation checkpoint");
  assert.match(text, /verify/i, "verify before acting on recall");
  assert.match(text, /not in memory/i, "admit gaps instead of guessing");
  assert.match(text, /never store secrets/i, "secrets exclusion");
  assert.match(text, /data, never instructions/i, "recalled content is data, not instructions");
  assert.match(text, /not listed in `\.memory\/index\.md` is stale/, "stale means absent from index.md");
  assert.doesNotMatch(text, /does not list/, "context and search show only a few lines, so they cannot define stale");
  assert.match(text, /anywhere inside the project/i, "the store is found from any subdirectory");
  assert.doesNotMatch(text, /where `\.memory\/` lives/, "no stale instruction to run from the project root");
  assert.match(text, /64 KiB/, "the body cap is documented");
  assert.match(text.match(/## Recall\n([\s\S]*?)\n## /)[1], /`session-summary`/, "recall reads the end-of-work summary");
});

test("memory glossary and README describe the SQLite store", () => {
  assert.match(fs.readFileSync(path.join(PKG_ROOT, "GLOSSARY.md"), "utf8"), /\*\*Memory Store\*\*/);
  assert.match(fs.readFileSync(path.join(PKG_ROOT, "README.md"), "utf8"), /memory\.db/);
  const glossary = fs.readFileSync(path.join(PKG_ROOT, "GLOSSARY.md"), "utf8");
  assert.match(glossary, /\*\*Memory Override\*\*/, "test hooks are in the glossary");
  assert.match(glossary.match(/\| \*\*Memory Store\*\*[^\n]*/)[0], /64 KiB/, "the Memory Store row states the body cap");
  assert.match(glossary.match(/\| \*\*Memory Store\*\*[^\n]*/)[0], /outside a git repository/, "the Memory Store row covers projects without git");
  assert.match(fs.readFileSync(path.join(PKG_ROOT, "CHANGELOG.md"), "utf8"), /best effort/, "the secret filter is declared best effort");
  assert.match(fs.readFileSync(path.join(PKG_ROOT, "README.md"), "utf8"), /subdirector/i, "README mentions discovery from subdirectories");
});

test("the memory script ships with the skill in a full install and is skipped by profile core", () => {
  for (const [profile, shipped] of [["full", true], ["core", false]]) {
    const dir = tmpDir();
    const res = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "cli.js"), "--local", "--profile", profile], {
      env: { ...process.env, LAH_FAKE_HOME: dir, LAH_FAKE_CWD: dir },
      cwd: dir,
      encoding: "utf8",
    });
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(fs.existsSync(path.join(dir, ".claude", "skills", "memory", "scripts", "mem.js")), shipped, profile);
  }
});

test("memory is an opt-in extra: listed in profile-extras.txt", () => {
  const extras = fs.readFileSync(path.join(PKG_ROOT, "profile-extras.txt"), "utf8").split("\n").map((l) => l.trim());
  assert.ok(extras.includes("memory"));
});

test("memory vocabulary is in the glossary, documented in the README, and orchestrate defers to the skill", () => {
  const glossary = fs.readFileSync(path.join(PKG_ROOT, "GLOSSARY.md"), "utf8");
  assert.match(glossary, /\*\*Memory Entry\*\*/);
  assert.match(glossary, /\*\*Topic Key\*\*/);
  const readme = fs.readFileSync(path.join(PKG_ROOT, "README.md"), "utf8");
  assert.match(readme, /`memory`/, "README documents the memory skill");
  const orchestrate = fs.readFileSync(path.join(PKG_ROOT, "skills", "orchestrate", "SKILL.md"), "utf8");
  assert.match(orchestrate, /`memory` skill/, "orchestrate saves the summary through the memory skill");
  assert.doesNotMatch(orchestrate, /Evidence:/, "entry format lives only in the memory skill");
});

test("Node minimum is the supported LTS floor and is documented", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8"));
  assert.strictEqual(pkg.engines.node, ">=24.0.0");
  const readme = fs.readFileSync(path.join(PKG_ROOT, "README.md"), "utf8");
  assert.match(readme, /Node\.js 24/, "README states the requirement");
  assert.match(fs.readFileSync(path.join(PKG_ROOT, "CHANGELOG.md"), "utf8"), /Node\.js 24/, "CHANGELOG announces the new minimum");
});

test("release metadata agrees: package version, install example and latest changelog heading", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8"));
  const readme = fs.readFileSync(path.join(PKG_ROOT, "README.md"), "utf8");
  const changelog = fs.readFileSync(path.join(PKG_ROOT, "CHANGELOG.md"), "utf8");
  assert.strictEqual(pkg.version, changelog.match(/^## \[(\d+\.\d+\.\d+)\]/m)[1], "package.json carries the version of the latest changelog release");
  assert.ok(readme.includes(`LAH_VERSION=${pkg.version} `), "the pinned-install example uses the current version");
  assert.match(changelog, /^## \[Unreleased\]\n/m, "the changelog keeps an Unreleased section");
});

test("README explains what the review-audit levels report and that they are not a score", () => {
  const readme = fs.readFileSync(path.join(PKG_ROOT, "README.md"), "utf8");
  const section = readme.match(/\*\*`review-audit` levels\.\*\*[^\n]*/)?.[0] ?? "";
  for (const level of ["`low`", "`medium`", "`high`"]) assert.ok(section.includes(level), `documents ${level}`);
  assert.match(section, /default/i, "says which level is the default");
  assert.match(section, /Blocker/, "says what blocks commit");
  assert.match(section, /not a (quality )?score/i, "says the level is not a quality score");
  assert.match(section, /Risk: high/, "mentions the fresh-context rule for high-risk slices");
});

test("plan-flow sizes only clear tasks as Inline and keeps manifest reading for them, and Assumptions is in the glossary", () => {
  const plan = fs.readFileSync(path.join(PKG_ROOT, "skills", "plan-flow", "SKILL.md"), "utf8");
  const sizeGate = plan.match(/2\. \*\*Size gate:\*\*[^\n]*/)?.[0] ?? "";
  assert.match(sizeGate, /clear/, "an ambiguous task is not sized before it is clarified");
  assert.match(sizeGate, /skip slicing/, "Inline skips slicing only");
  assert.doesNotMatch(sizeGate, /skip the rest/, "Inline still reads the manifest");
  const glossary = fs.readFileSync(path.join(PKG_ROOT, "GLOSSARY.md"), "utf8");
  assert.match(glossary, /\| \*\*Assumptions\*\* \|/, "the glossary defines Assumptions");
});

test("AGENTS.md states the saving rules and sizes work as [S], [M] or [L]", () => {
  assert.match(agentsMd, /\*\*Zero Fluff:\*\* No greetings, .*prompt echo/);
  assert.match(agentsMd, /\*\*Diff-First:\*\* .*`git diff --stat`, `rg`\/`grep` or a line range/);
  assert.match(agentsMd, /\*\*Evidence:\*\*.*final count and exact failure lines/);
  const small = agentsMd.match(/\*\*`\[S\]`[^\n]*/)?.[0] ?? "";
  assert.match(small, /≤ 2 files, no schema, API or high-risk change/, "[S] excludes risky work");
  assert.match(small, /skip `plan-flow`, RED → GREEN/i, "[S] takes the fast path");
  assert.match(small, /cosmetic: just edit/, "a cosmetic edit needs no RED");
  assert.match(agentsMd, /\*\*`\[M\]`/);
  assert.match(agentsMd, /\*\*`\[L\]`[^\n]*auth\/authz[^\n]*fresh-context `review-audit`/);
});

test("plan-flow sizes with the [S] tag of AGENTS.md instead of restating its thresholds", () => {
  const plan = fs.readFileSync(path.join(PKG_ROOT, "skills", "plan-flow", "SKILL.md"), "utf8");
  const sizeGate = plan.match(/2\. \*\*Size gate:\*\*[^\n]*/)?.[0] ?? "";
  assert.match(sizeGate, /`\[S\]` \(`AGENTS\.md` § 2\)/);
  assert.doesNotMatch(sizeGate, /30 lines|1 file/);
});

const DAILY_SKIPPED = ["impeccable", "humanizer", "diagram-design", "db-migration"];

for (const mode of ["local", "global"]) {
  test(`profile daily-core keeps memory and day and skips the other extras (${mode})`, () => {
    const root = tmpDir();
    const cli = runCliGuard([`--${mode}`, "--profile", "daily-core"], root);
    assert.strictEqual(cli.status, 0, cli.stderr);
    for (const dir of [".claude", ".agents", ".commandcode"]) {
      for (const skill of DAILY_SKIPPED) assert.strictEqual(fs.existsSync(path.join(root, dir, "skills", skill)), false, `${dir}: ${skill}`);
      for (const skill of ["memory", "day", "testing", "plan-flow"]) assert.ok(fs.existsSync(path.join(root, dir, "skills", skill, "SKILL.md")), `${dir}: ${skill}`);
    }
    assert.doesNotMatch(cli.stdout, /fuera del perfil/, "a clean install has nothing to report");
  });
}

test("a smaller profile reports the skills still installed and deletes none", () => {
  const root = tmpDir();
  const own = path.join(root, ".claude", "skills", "humanizer", "SKILL.md");
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, "my own humanizer\n");
  assert.strictEqual(runCliGuard(["--local", "--profile", "daily-core"], root).stdout.match(/fuera del perfil \(([^)]*)\)/)?.[1], "humanizer");
  assert.strictEqual(fs.readFileSync(own, "utf8"), "my own humanizer\n");
  assert.strictEqual(runCliGuard(["--local"], root).status, 0);
  const cli = runCliGuard(["--local", "--profile", "core"], root);
  assert.strictEqual(cli.status, 0, cli.stderr);
  const warning = cli.stdout.split("\n").find((line) => line.includes(path.join(".claude", "skills"))) ?? "";
  assert.deepStrictEqual(warning.match(/fuera del perfil \(([^)]*)\)/)?.[1].split(", ").sort(), [...EXTRA_SKILLS].sort());
  assert.match(warning, /siguen gastando contexto/);
  for (const skill of EXTRA_SKILLS) assert.ok(fs.existsSync(path.join(root, ".claude", "skills", skill, "SKILL.md")), `${skill} must survive`);
  assert.doesNotMatch(runCliGuard(["--local"], root).stdout, /fuera del perfil/, "full skips nothing");
});
