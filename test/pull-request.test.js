"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const { PKG_ROOT } = require("../bin/cli.js");
const { isolatedEnv } = require("./git-env.js");
const { Repo, SKIP, featureBranch } = require("./git-repo.js");
const { tmpDir } = require("./tmp.js");

const SCRIPT = path.join(PKG_ROOT, "skills", "pull-request", "scripts", "preflight.js");
const PUSH = "git push --no-follow-tags --recurse-submodules=check -u origin refs/heads/feature/x:refs/heads/feature/x";

/**
 * @param {string} cwd
 * @param {string[]} [args]
 * @param {NodeJS.ProcessEnv} [env]
 */
function run(cwd, args = [], env = isolatedEnv()) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env, encoding: "utf8", timeout: 30000 });
}

/** @param {Repo} repo @param {...string} args @returns {any} the report of a run that must exit 0 */
function report(repo, ...args) {
  const res = run(repo.root, args);
  assert.strictEqual(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

/** @param {string} text @returns {string} the object hash git gives it, as `git hash-object --stdin` does */
function hashOf(text) {
  return spawnSync("git", ["hash-object", "--stdin"], { input: text, env: isolatedEnv(), encoding: "utf8" }).stdout.trim();
}

/** @param {any} result @returns {string[]} the commit subjects of a report */
function subjects(result) {
  return result.commits.map((/** @type {{ subject: string }} */ commit) => commit.subject);
}

test("preflight reports a clean feature branch against the default branch", { skip: SKIP }, () => {
  const repo = featureBranch();
  assert.deepStrictEqual(report(repo), {
    branch: "feature/x",
    base: "main",
    origin: true,
    commits: [{ sha: repo.git("rev-parse", "HEAD").trim(), subject: "work", diffHash: hashOf(repo.git("diff", "HEAD~1", "HEAD")) }],
    branchHash: hashOf(repo.git("diff", "refs/remotes/origin/main...HEAD")),
    changedLines: 2,
    templates: [],
    refusedTemplates: [],
    untracked: [],
    untrackedTotal: 0,
    secrets: [],
    repo: null,
    publish: { possible: false, reason: "origin is not a hosted repository", fork: false },
    pullRequest: null,
    push: PUSH,
    blockers: [],
  });
});

test("preflight ignores the untracked state folders of the harness and lists other untracked files", { skip: SKIP }, () => {
  const repo = featureBranch();
  for (const file of [".tasks/current.md", ".memory/index.md", "notes/to do ñ.txt"]) repo.write(file, "x\n");
  const result = JSON.parse(run(path.join(repo.root, "notes")).stdout);
  assert.deepStrictEqual(result.untracked, ["notes/to do ñ.txt"]);
  assert.deepStrictEqual(result.blockers, []);
});

test("preflight blocks on uncommitted changes to tracked files", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.write("a.txt", "edited\n");
  assert.deepStrictEqual(report(repo).blockers, ["uncommitted changes"]);
  repo.git("add", "a.txt");
  assert.deepStrictEqual(report(repo).blockers, ["uncommitted changes"]);
});

for (const name of ["master", "develop"]) {
  test(`preflight reads the default branch of origin when it is ${name}, listing commits oldest first`, { skip: SKIP }, () => {
    const repo = featureBranch(name);
    repo.commit("later.txt");
    const result = report(repo);
    assert.strictEqual(result.base, name);
    assert.deepStrictEqual(subjects(result), ["work", "later.txt"]);
  });
}

test("preflight takes --base from origin and blocks one that is missing or unsafe", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("push", "-q", "origin", "main:refs/heads/release/1.x");
  assert.strictEqual(report(repo, "--base", "release/1.x").base, "release/1.x");
  assert.deepStrictEqual(report(repo, "--base", "draft").blockers, ["base draft is not a branch of origin"]);
  assert.deepStrictEqual(report(repo, "--base", "+main").blockers, ["unsafe base branch name"]);
});

test("preflight refuses any other argument", { skip: SKIP }, () => {
  const repo = featureBranch();
  for (const args of [["draft"], ["--base"], ["--base", "main", "draft"], ["--other", "main"]]) {
    const res = run(repo.root, args);
    assert.strictEqual(res.status, 2, args.join(" "));
    assert.match(res.stderr, /usage: preflight\.js \[--base <branch>\]/);
    assert.strictEqual(res.stdout, "");
  }
});

test("preflight blocks a branch with no commits ahead of the base", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("reset", "-q", "--keep", "origin/main");
  assert.deepStrictEqual(report(repo).blockers, ["no commits ahead of main"]);
});

test("preflight blocks the base branch and the default branch", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("push", "-q", "origin", "main:refs/heads/develop");
  repo.git("push", "-q", "origin", "refs/heads/feature/x:refs/heads/feature/x");
  const blocker = "the current branch is the base or the default branch";
  assert.ok(report(repo, "--base", "feature/x").blockers.includes(blocker));
  repo.git("switch", "-q", "main");
  assert.ok(report(repo, "--base", "develop").blockers.includes(blocker));
});

test("preflight says the size of a branch is unknown, not zero, when it never looked at it", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("switch", "-q", "--detach");
  assert.deepStrictEqual([report(repo).changedLines, report(repo).branchHash], [null, null]);
});

test("preflight stops before fetching on an unsafe branch name or a detached HEAD", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("update-ref", "-d", "refs/remotes/origin/main");
  const changes = [
    ["switch", "-q", "-c", "+victim"],
    ["switch", "-q", "-c", "f/$(touch${IFS}PWNED)"],
    ["switch", "-q", "-c", "feature/x\u00a0"],
    ["switch", "-q", "--detach"],
  ];
  for (const change of changes) {
    repo.git(...change);
    const result = report(repo);
    assert.deepStrictEqual([result.branch, result.blockers], [null, ["unsafe branch name or detached HEAD"]], change.join(" "));
  }
  assert.strictEqual(repo.git("for-each-ref", "refs/remotes/origin/main"), "");
});

test("preflight lists the commits against another base in a single-branch clone", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("push", "-q", "origin", "main:refs/heads/develop");
  repo.git("update-ref", "-d", "refs/remotes/origin/develop");
  repo.git("config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
  assert.deepStrictEqual(subjects(report(repo, "--base", "develop")), ["work"]);
});

test("preflight changes no local branch under a mirror-style fetch refspec", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("switch", "-q", "main");
  repo.commit("local-only.txt");
  repo.git("switch", "-q", "feature/x");
  repo.git("config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
  repo.git("config", "fetch.prune", "true");
  const before = repo.git("for-each-ref", "refs/heads");
  report(repo);
  assert.strictEqual(repo.git("for-each-ref", "refs/heads"), before);
});

test("preflight without origin compares against --base, main or master, and blocks without any", { skip: SKIP }, () => {
  const repo = new Repo();
  repo.git("switch", "-q", "-c", "feature/x");
  repo.commit("work.txt");
  /** @type {[string, string, string[]][]} each rename of the base, and the arguments that then find it */
  const bases = [["main", "main", []], ["main", "master", []], ["master", "trunk", ["--base", "trunk"]]];
  for (const [from, base, args] of bases) {
    repo.git("branch", "-q", "-M", from, base);
    const result = report(repo, ...args);
    assert.deepStrictEqual([result.origin, result.base, subjects(result), result.blockers], [false, base, ["work.txt"], []], base);
  }
  assert.deepStrictEqual(report(repo).blockers, ["cannot determine the base branch; pass --base"]);
});

/** @param {string} url what a fake git claims it failed to reach @returns {string} the stderr of a preflight that exits 2 */
function failureShowing(url) {
  const shim = tmpDir("lah-shim-");
  fs.writeFileSync(path.join(shim, "git"), `#!/bin/sh\necho "fatal: unable to access '${url}'" >&2\nexit 128\n`, { mode: 0o755 });
  const res = run(shim, [], { ...isolatedEnv(), PATH: shim });
  assert.strictEqual(res.status, 2);
  return res.stderr;
}

const NO_WINDOWS = { skip: process.platform === "win32" ? "the fake git is a shell script" : false };

test("preflight exits 2 without printing the credentials of a failing remote", NO_WINDOWS, () => {
  const stderr = failureShowing("https://user:placeholder@example.invalid/r.git/");
  assert.match(stderr, /https:\/\/example\.invalid\/r\.git/);
  assert.doesNotMatch(stderr, /placeholder/);
});

test("preflight hides a password with a slash and an access token in the query of a failing remote", NO_WINDOWS, () => {
  const stderr = `${failureShowing("https://user:place/holder@example.invalid/r.git")}${failureShowing("https://example.invalid/r.git?access_token=placeholder&x=1")}`;
  assert.doesNotMatch(stderr, /holder|placeholder/);
  assert.match(stderr, /example\.invalid\/r\.git/);
});

test("preflight leaves a URL without credentials intact, even with an @ in its path", NO_WINDOWS, () => {
  assert.match(failureShowing("https://example.invalid/a@b/r.git"), /https:\/\/example\.invalid\/a@b\/r\.git/);
});

test("preflight runs when installed inside a project whose package.json declares ES modules", { skip: SKIP }, () => {
  const repo = featureBranch();
  const installed = path.join(".claude", "skills", "pull-request", "scripts");
  repo.write("package.json", '{ "type": "module" }\n');
  fs.cpSync(path.dirname(SCRIPT), path.join(repo.root, installed), { recursive: true });
  const res = spawnSync(process.execPath, [path.join(installed, "preflight.js")], { cwd: repo.root, env: isolatedEnv(), encoding: "utf8", timeout: 30000 });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.strictEqual(JSON.parse(res.stdout).branch, "feature/x");
});

const SECRET_BLOCKER = "secret file in the commits to push";

/** @param {Repo} repo removes the file in a commit of its own */
function remove(repo, /** @type {string} */ file) {
  repo.git("rm", "-q", file);
  repo.git("commit", "-q", "-m", `remove ${file}`);
}

test("preflight lists secret files the history carries, also removed or merged in, but not the removal of one on the base", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("switch", "-q", "main");
  repo.commit("old.pem");
  repo.git("push", "-q", "origin", "main");
  repo.git("switch", "-q", "-c", "side");
  repo.commit("b.txt");
  repo.git("switch", "-q", "feature/x");
  repo.git("merge", "-q", "--no-edit", "main");
  remove(repo, "old.pem");
  repo.commit("dummy.pem");
  remove(repo, "dummy.pem");
  repo.git("merge", "-q", "--no-ff", "--no-commit", "side");
  repo.write("merge.key", "placeholder\n");
  repo.git("add", "merge.key");
  repo.git("commit", "-q", "-m", "merge");
  const result = report(repo);
  assert.deepStrictEqual(result.secrets, ["dummy.pem", "merge.key"]);
  assert.deepStrictEqual(result.blockers, [SECRET_BLOCKER]);
});

test("preflight does not list the files a merge of the base brings in", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("switch", "-q", "main");
  repo.commit("base-only.pem");
  repo.git("push", "-q", "origin", "main");
  repo.git("switch", "-q", "feature/x");
  repo.git("merge", "-q", "--no-edit", "main");
  assert.deepStrictEqual(report(repo).secrets, []);
});

test("preflight flags every secret name of the guard policy and the other SSH keys", { skip: SKIP }, () => {
  const policy = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "guard", "policy.json"), "utf8")).secrets;
  const names = [
    ...policy.basenames.map((/** @type {string} */ pattern) => pattern.replace("*", "x")),
    ...policy.paths,
    ...policy.directories.map((/** @type {string} */ directory) => `${directory}/known`),
    ...["id_dsa", "id_ecdsa", "id_ed25519_work", "id_ed25519_sk", "id_rsa.bak", "id_rsa.old", "id_rsa_github.com", "deploy/.ENV", "certs/Key.PEM", "home/.SSH/config", ".envrc", "cl\u00e9s \u00f1/to do.key"],
  ];
  const repo = featureBranch();
  for (const name of names) repo.write(name, "placeholder\n");
  repo.git("add", "--force", ...names);
  repo.git("commit", "-q", "-m", "names");
  assert.deepStrictEqual(report(repo).secrets, [...names].sort());
});

test("preflight accepts the example environment file, public keys and ordinary names", { skip: SKIP }, () => {
  const repo = featureBranch();
  for (const name of [...[".env.example", "app/.ENV.EXAMPLE", "id_rsa.pub", "id_ed25519_work.pub"], ...["environment.md", "keys.js", "pem/readme", "src/id_rsa_test.go", "id_ecdsa.py", "lib/id_ed25519.rs", ".aws/config", "src/credentials.ts", "gh/hosts.yml", "my.netrc.md"]]) {
    repo.commit(name);
  }
  const result = report(repo);
  assert.deepStrictEqual([result.secrets, result.blockers], [[], []]);
});

test("preflight lists a secret that a later commit renamed to a harmless name", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.commit("dummy.key");
  repo.git("mv", "dummy.key", "notes.txt");
  repo.git("commit", "-q", "-m", "rename");
  assert.deepStrictEqual(report(repo).secrets, ["dummy.key"]);
});

test("preflight sees every path whatever git config says", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.commit("top.pem");
  repo.write("sub/file.txt", "x\n");
  repo.git("add", "sub/file.txt");
  repo.git("commit", "-q", "-m", "sub");
  repo.git("config", "diff.relative", "true");
  repo.git("config", "log.showRoot", "false");
  assert.deepStrictEqual(JSON.parse(run(path.join(repo.root, "sub")).stdout).secrets, ["top.pem"]);
  repo.git("switch", "-q", "--orphan", "unrelated");
  repo.commit("root.pem");
  assert.deepStrictEqual(report(repo).secrets, ["root.pem"]);
});

test("preflight scans the commits that would be pushed, not their local replacements", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.commit("dummy.pem");
  const real = repo.git("rev-parse", "HEAD").trim();
  const empty = repo.git("commit-tree", "HEAD~1^{tree}", "-p", "HEAD~1", "-m", "clean").trim();
  repo.git("replace", real, empty);
  assert.deepStrictEqual(report(repo).secrets, ["dummy.pem"]);
});

test("preflight is not fooled by a local branch named like the remote base", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.commit("dummy.pem");
  repo.git("branch", "origin/main");
  const result = report(repo);
  assert.deepStrictEqual([result.secrets, subjects(result)], [["dummy.pem"], ["work", "dummy.pem"]]);
});

test("preflight reads no file contents: in a blob-less partial clone it fetches no blob", { skip: SKIP }, () => {
  const server = new Repo();
  server.git("config", "uploadpack.allowFilter", "true");
  server.git("switch", "-q", "-c", "feature/x");
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index}\n`).join("");
  server.write("dummy.key", lines);
  server.git("add", "dummy.key");
  server.git("commit", "-q", "-m", "add");
  server.git("rm", "-q", "dummy.key");
  server.write("notes.txt", `${lines}renamed\n`);
  server.git("add", "notes.txt");
  server.git("commit", "-q", "-m", "rename with an edit");
  server.git("switch", "-q", "main");
  const clone = path.join(tmpDir("lah-clone-"), "work");
  server.git("clone", "-q", "--filter=blob:none", "--branch", "feature/x", `file://${server.root}`, clone);
  const missing = () => server.git("-C", clone, "rev-list", "--objects", "--all", "--missing=print").split("\n").filter((line) => line.startsWith("?"));
  const before = missing();
  assert.ok(before.length > 0, "the clone starts without the blobs of older commits");
  const res = run(clone);
  assert.strictEqual(res.status, 0, res.stderr);
  assert.deepStrictEqual(JSON.parse(res.stdout).secrets, ["dummy.key"]);
  assert.deepStrictEqual(missing(), before);
});

test("preflight lists at most 50 untracked files and counts them all, leaving the state folders out", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.write(".tasks/current.md", "x\n");
  for (let index = 0; index < 50; index += 1) repo.write(`new/f${String(index).padStart(2, "0")}.txt`, "x\n");
  const exact = report(repo);
  assert.deepStrictEqual([exact.untracked.length, exact.untrackedTotal], [50, 50]);
  repo.write("new/f50.txt", "x\n");
  const over = report(repo);
  assert.deepStrictEqual([over.untracked.length, over.untrackedTotal, over.untracked[0], over.blockers], [50, 51, "new/f00.txt", []]);
});

test("preflight leaves FETCH_HEAD and the index of the repository as they were, also from a subdirectory", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("push", "-q", "origin", "main:refs/heads/other");
  repo.git("fetch", "-q", "origin", "other");
  const fetchHead = path.join(repo.root, ".git", "FETCH_HEAD");
  const index = path.join(repo.root, ".git", "index");
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(path.join(repo.root, "a.txt"), later, later);
  const before = [fs.readFileSync(fetchHead, "utf8"), fs.readFileSync(index)];
  repo.write("sub/x.txt", "x\n");
  assert.strictEqual(run(path.join(repo.root, "sub")).status, 0);
  assert.strictEqual(fs.readFileSync(fetchHead, "utf8"), before[0], "FETCH_HEAD");
  assert.ok(fs.readFileSync(index).equals(before[1]), "index");
});

test("preflight prints the push command only when nothing blocks and there is an origin", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.write("a.txt", "edited\n");
  const blocked = report(repo);
  assert.deepStrictEqual([blocked.push, blocked.publish.possible, blocked.publish.reason], [null, false, "blockers stop the pull request"]);
  repo.git("checkout", "-q", "--", "a.txt");
  repo.git("remote", "remove", "origin");
  const local = report(repo, "--base", "main");
  assert.deepStrictEqual([local.push, local.publish.reason], [null, "no origin remote"]);
});

test("preflight blocks when a push URL names another repository, or there are several", { skip: SKIP }, () => {
  const repo = featureBranch();
  const other = tmpDir("lah-other-");
  repo.git("init", "-q", "--bare", other);
  const blocker = "a push URL of origin names another repository";
  repo.git("config", "remote.origin.pushurl", other);
  const redirected = report(repo);
  assert.deepStrictEqual([redirected.blockers, redirected.push], [[blocker], null]);
  repo.git("config", "remote.origin.pushurl", repo.git("remote", "get-url", "origin").trim());
  assert.deepStrictEqual(report(repo).blockers, []);
  repo.git("config", "--add", "remote.origin.pushurl", other);
  assert.deepStrictEqual(report(repo).blockers, [blocker]);
});

const { hostedUrl, remoteIdentity, readPublish, readReview } = require(SCRIPT);

/**
 * Runs a callback with fake `ssh` and `gh` executables first on PATH, and returns what they were called with.
 * @param {{ ssh?: string, view?: unknown, list?: unknown }} fakes ssh: its `hostname` answer; view and list: the JSON gh prints
 * @param {() => void} body
 * @returns {string[]} one line per call, `<tool> <arguments>`
 */
function withFakes(fakes, body) {
  const dir = tmpDir("lah-fakes-");
  const log = path.join(dir, "calls.log");
  const script = (/** @type {string} */ name, /** @type {string} */ lines) =>
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${lines}\n`, { mode: 0o755 });
  script("ssh", `echo "hostname ${fakes.ssh ?? "github.com"}"`);
  const answers = { view: fakes.view, list: fakes.list };
  for (const [name, value] of Object.entries(answers)) {
    if (value !== undefined) fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(value));
  }
  script("gh", `case "$1 $2" in "repo view") cat "${dir}/view.json" ;; "pr list") cat "${dir}/list.json" ;; *) exit 64 ;; esac`);
  const before = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${before}`;
  try {
    body();
  } finally {
    process.env.PATH = before;
  }
  return fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
}

test("remoteIdentity and hostedUrl read https, ssh and scp-like remotes without credentials", NO_WINDOWS, () => {
  const calls = withFakes({ ssh: "github.com" }, () => {
    for (const url of ["https://user:pw@github.com/o/n.git", "https://GitHub.com/o/n/", "git@github.com:o/n.git", "ssh://git@github.com:22/o/n.git", "git@work-alias:o/n"]) {
      assert.strictEqual(hostedUrl(url), "https://github.com/o/n", url);
      assert.strictEqual(remoteIdentity(url), `https://github.com/o/n:${url.includes(":22/") ? "22" : ""}`, url);
    }
  });
  assert.ok(calls.every((call) => /^ssh -G [A-Za-z0-9.-]+$/.test(call)), calls.join("|"));
  assert.ok(calls.includes("ssh -G work-alias"));
});

test("hostedUrl is null for a local path and never runs ssh for an option-shaped host", NO_WINDOWS, () => {
  const calls = withFakes({}, () => {
    for (const url of ["/tmp/some/repo.git", "file:///tmp/some/repo.git", "../repo", "-oProxyCommand=touch${IFS}PWNED:o/n", "ssh://-oProxyCommand=x/o/n"]) {
      assert.strictEqual(hostedUrl(url), null, url);
    }
  });
  assert.deepStrictEqual(calls, []);
});

test("hostedUrl keeps a name that could reach a shell out of the repository, and trims slashes in linear time", NO_WINDOWS, () => {
  const hostile = ["git://127.0.0.1:1/a/b$(touch${IFS}PWNED)", "https://github.com/o/n;touch x", "https://github.com/o/n`id`", "https://github.com/o/n&x", "https://github.com/o/../n", "https://github.com/./n", "https://github.com/o/n x", "https://github.com/o/n'x", "git@github.com:o/n$HOME"];
  const started = Date.now();
  withFakes({}, () => {
    for (const url of hostile) assert.strictEqual(hostedUrl(url), null, url);
    assert.strictEqual(hostedUrl(`https://github.com/o/n${"/".repeat(1000000)}`), "https://github.com/o/n");
    assert.strictEqual(hostedUrl(`https://github.com/o/n${"/".repeat(200000)}x`), null);
  });
  assert.ok(Date.now() - started < 3000, "a long run of slashes costs linear time");
});

test("hostedUrl refuses a host that ssh resolves to something that is not a host name", NO_WINDOWS, () => {
  withFakes({ ssh: "-oProxyCommand=touch" }, () => assert.strictEqual(hostedUrl("git@alias:o/n"), null));
});

test("remoteIdentity tells explicit ports apart and still equates https, ssh and scp forms of one repository", NO_WINDOWS, () => {
  withFakes({ ssh: "github.com" }, () => {
    assert.notStrictEqual(remoteIdentity("https://h.invalid:8443/a/b"), remoteIdentity("https://h.invalid:1/a/b"));
    assert.notStrictEqual(remoteIdentity("ssh://git@h.invalid:2222/a/b"), remoteIdentity("ssh://git@h.invalid/a/b"));
    assert.strictEqual(remoteIdentity("https://h.invalid:8443/a/b"), remoteIdentity("https://u@h.invalid:8443/a/b.git"));
    assert.strictEqual(remoteIdentity("https://github.com/o/n"), remoteIdentity("git@github.com:o/n"));
  });
});

test("readReview stops hashing single commits when its time is up and still hashes the branch", { skip: SKIP }, () => {
  const repo = featureBranch();
  const target = hostedReport();
  target.commits = [{ sha: repo.git("rev-parse", "HEAD").trim(), subject: "work", diffHash: null }];
  const before = process.cwd();
  process.chdir(repo.root);
  try {
    readReview(target, "refs/remotes/origin/main", 0);
    assert.deepStrictEqual([target.commits[0].diffHash, typeof target.branchHash, target.changedLines], [null, "string", 2]);
    readReview(target, "refs/remotes/origin/main", 60000);
    assert.strictEqual(typeof target.commits[0].diffHash, "string");
  } finally {
    process.chdir(before);
  }
});

/** @param {string[]} [blockers] @returns {any} a report ready for readPublish */
function hostedReport(blockers = []) {
  return { branch: "feature/x", base: "main", origin: true, repo: "https://github.com/o/n", blockers, publish: null, pullRequest: null, push: null };
}

const OWN_PR = { number: 7, body: "text", baseRefName: "main", isDraft: false, isCrossRepository: false };
const VIEW = { isFork: false, parent: null };

test("readPublish asks gh about the repository of origin only and returns the open pull request of this branch", NO_WINDOWS, () => {
  const result = hostedReport();
  const calls = withFakes({ view: VIEW, list: [{ ...OWN_PR, number: 3, baseRefName: "release" }, OWN_PR] }, () => readPublish(result));
  assert.deepStrictEqual(calls, [
    "gh repo view https://github.com/o/n --json isFork,parent",
    "gh pr list --repo https://github.com/o/n --head feature/x --state open --json number,body,baseRefName,isDraft,isCrossRepository",
  ]);
  assert.deepStrictEqual(result.pullRequest, { number: 7, body: "text", isDraft: false });
  assert.deepStrictEqual([result.publish, result.blockers, result.push], [{ possible: true, reason: "", fork: false }, [], PUSH]);
});

test("readPublish blocks on a pull request for another base and ignores one from a fork", NO_WINDOWS, () => {
  const other = hostedReport();
  withFakes({ view: VIEW, list: [{ ...OWN_PR, number: 9, baseRefName: "develop" }] }, () => readPublish(other));
  assert.deepStrictEqual([other.blockers, other.publish.possible, other.push], [["open pull request #9 targets develop, not main"], false, null]);
  const forked = hostedReport();
  withFakes({ view: VIEW, list: [{ ...OWN_PR, isCrossRepository: true }] }, () => readPublish(forked));
  assert.deepStrictEqual([forked.pullRequest, forked.blockers, forked.publish.possible], [null, [], true]);
});

test("readPublish is not a failure without gh or a login, and says when origin is a fork", NO_WINDOWS, () => {
  const none = hostedReport();
  withFakes({}, () => readPublish(none));
  assert.deepStrictEqual([none.publish, none.blockers, none.push], [{ possible: false, reason: "gh is missing or not logged in", fork: false }, [], PUSH]);
  const listFails = hostedReport();
  withFakes({ view: VIEW }, () => readPublish(listFails));
  assert.deepStrictEqual([listFails.publish.possible, listFails.blockers, listFails.push], [false, [], PUSH]);
  const fork = hostedReport();
  withFakes({ view: { isFork: true, parent: { nameWithOwner: "up/n" } }, list: [] }, () => readPublish(fork));
  assert.deepStrictEqual(fork.publish, { possible: true, reason: "origin is a fork of up/n: a pull request opens inside the fork", fork: true });
});

test("preflight's hashes and line count ignore the diff settings of git config", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.write("a.txt", "one\nTWO\nthree\n");
  repo.write("b.txt", "b\n");
  repo.git("add", "a.txt", "b.txt");
  repo.git("commit", "-q", "-m", "two files");
  repo.write("café.txt", "x\n");
  repo.write("sub/c.txt", "a\n\nb\nc\n");
  repo.git("add", "café.txt", "sub/c.txt");
  repo.git("commit", "-q", "-m", "blank line and accent");
  repo.write("sub/c.txt", "a\n\nB\nc\n");
  repo.git("commit", "-q", "-am", "edit near a blank line");
  const order = path.join(tmpDir("lah-order-"), "order");
  fs.writeFileSync(order, "b.txt\na.txt\n");
  const plain = repo.git("diff", "HEAD~1", "HEAD");
  const clean = report(repo);
  const settings = [["diff.orderFile", order], ["core.quotePath", "false"], ["diff.suppressBlankEmpty", "true"], ["diff.relative", "true"], ["color.ui", "always"], ["diff.noprefix", "true"], ["diff.context", "0"], ["diff.algorithm", "patience"], ["core.abbrev", "12"], ["diff.renames", "false"], ["diff.mnemonicPrefix", "true"], ["diff.external", "false"]];
  for (const [key, value] of settings) repo.git("config", key, value);
  assert.notStrictEqual(repo.git("diff", "--no-ext-diff", "HEAD~1", "HEAD"), plain, "the settings change the plain diff");
  for (const result of [report(repo), JSON.parse(run(path.join(repo.root, "sub")).stdout)]) {
    assert.deepStrictEqual([result.commits, result.branchHash, result.changedLines], [clean.commits, clean.branchHash, clean.changedLines]);
  }
});

test("preflight hashes a merge against its first parent and the branch against the fetched base, not a stale local one", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.git("switch", "-q", "-c", "side", "main");
  repo.commit("side.txt");
  repo.git("push", "-q", "origin", "side:main");
  repo.git("switch", "-q", "feature/x");
  repo.git("fetch", "-q", "origin");
  repo.git("merge", "-q", "--no-ff", "-m", "merge base", "origin/main");
  const result = report(repo);
  const merge = result.commits.at(-1);
  assert.strictEqual(merge.subject, "merge base");
  assert.strictEqual(merge.diffHash, hashOf(repo.git("diff", `${merge.sha}^`, merge.sha)));
  assert.strictEqual(result.branchHash, hashOf(repo.git("diff", "refs/remotes/origin/main...HEAD")));
  assert.notStrictEqual(result.branchHash, hashOf(repo.git("diff", "main...HEAD")), "the local base is behind and would add the base's own work");
});

test("preflight counts the added and deleted lines of the branch and no line of a binary file", { skip: SKIP }, () => {
  const repo = featureBranch();
  repo.write("three.txt", "1\n2\n3\n");
  fs.writeFileSync(path.join(repo.root, "bin.dat"), Buffer.from([0, 1, 2, 0, 255]));
  repo.git("add", "three.txt", "bin.dat");
  repo.git("commit", "-q", "-m", "more");
  assert.strictEqual(report(repo).changedLines, 5);
});

test("preflight hashes the first 100 commits ahead and leaves the rest null", { skip: SKIP }, () => {
  const repo = featureBranch();
  for (let index = 0; index < 100; index += 1) repo.git("commit", "--allow-empty", "-q", "-m", `empty ${index}`);
  const hashes = report(repo).commits.map((/** @type {{ diffHash: string | null }} */ commit) => commit.diffHash);
  assert.deepStrictEqual([hashes.length, hashes.slice(0, 100).every((hash) => typeof hash === "string"), hashes[100]], [101, true, null]);
});

test("preflight lists pull request templates of the root, .github and docs in any case, and refuses a symlink", NO_WINDOWS, () => {
  const repo = featureBranch();
  for (const file of ["PULL_REQUEST_TEMPLATE.md", ".github/pull_request_template.md", "docs/Pull_Request_Template.md", ".github/PULL_REQUEST_TEMPLATE/bug.md", ".github/PULL_REQUEST_TEMPLATE/$(touch${IFS}x).md", ".github/PULL_REQUEST_TEMPLATE/two words.md", "notes/pull_request_template.md"]) repo.write(file, "## What\n");
  fs.symlinkSync("../../PULL_REQUEST_TEMPLATE.md", path.join(repo.root, ".github", "PULL_REQUEST_TEMPLATE", "link.md"));
  repo.git("add", ".");
  repo.git("commit", "-q", "-m", "templates");
  const result = report(repo);
  assert.deepStrictEqual(result.templates, [".github/PULL_REQUEST_TEMPLATE/bug.md", ".github/pull_request_template.md", "PULL_REQUEST_TEMPLATE.md", "docs/Pull_Request_Template.md"]);
  assert.deepStrictEqual(result.refusedTemplates, [".github/PULL_REQUEST_TEMPLATE/$(touch${IFS}x).md", ".github/PULL_REQUEST_TEMPLATE/link.md", ".github/PULL_REQUEST_TEMPLATE/two words.md"]);
});
