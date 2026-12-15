#!/usr/bin/env node
"use strict";

const { spawnSync } = require("node:child_process");
const { devNull } = require("node:os");

/**
 * @typedef {{ sha: string, subject: string, diffHash: string | null }} Commit
 * @typedef {{ number: number, body: string, isDraft: boolean }} PullRequest
 * @typedef {{ possible: boolean, reason: string, fork: boolean }} Publish
 * @typedef {{ branch: string | null, base: string | null, origin: boolean, commits: Commit[], branchHash: string | null, changedLines: number | null, templates: string[], refusedTemplates: string[], untracked: string[], untrackedTotal: number, secrets: string[], repo: string | null, publish: Publish, pullRequest: PullRequest | null, push: string | null, blockers: string[] }} Report
 */

const USAGE = "usage: preflight.js [--base <branch>]";
/** No leading `+` or `-`, no shell syntax: such a name is safe as an argument and inside a refspec. */
const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
/** Folders the harness writes in a project; untracked, they are never part of a change. */
const STATE_DIRS = [".tasks/", ".memory/"];
const LOCAL_BASES = ["main", "master"];
/** File names that, on their own, say a file holds a secret; compared in lower case. */
const SECRET_NAME = /^(\.env.*|\.netrc(\..*)?|.*\.(pem|key|p12|pfx)|id_(rsa|dsa|ecdsa|ed25519).*)$/s;
/** The names among those that hold none: the example environment file, public SSH keys and source files such as `id_rsa_test.go`. */
const HARMLESS_NAME = /^(\.env\.example|id_.*\.(pub|c|cjs|cpp|cs|go|h|java|js|jsx|kt|mjs|php|py|rb|rs|swift|ts|tsx))$/s;
const SECRET_DIRECTORY = ".ssh";
/** Paths that name a credentials file by their last folders, compared in lower case: `~/.aws/credentials`. */
const SECRET_SUFFIXES = [".aws/credentials", ".config/gh/hosts.yml"];
/** Untracked files listed in the report; the rest are only counted, so a missing .gitignore cannot flood the agent. */
const MAX_UNTRACKED = 50;
/** Commits ahead whose diff is hashed one by one; a longer branch is told apart by its `branchHash`. */
const MAX_HASHED = 100;
/** Longest the single-commit hashes may take together; the rest stay null, which counts as unreviewed. */
const REVIEW_BUDGET_MS = 60000;
/** A template path or repository name may reach a shell, so only these characters are accepted. */
const SAFE_TEMPLATE_PATH = /^[A-Za-z0-9._/-]+$/;
const REPO_NAME = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/;
const TEMPLATE_PATH = /^(?:(?:\.github|docs)\/)?(?:pull_request_template\.md|pull_request_template\/[^/]+\.md)$/i;
/** Settings that change what `git diff` prints, put back to git's defaults so a hash does not depend on the user's config. */
const DIFF_DEFAULTS = [
  "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false", "-c", "diff.context=3", "-c", "diff.algorithm=default",
  "-c", "diff.renames=true", "-c", "diff.indentHeuristic=true", "-c", "diff.interHunkContext=0",
  "-c", "core.abbrev=auto", "-c", "core.quotePath=true", "-c", "diff.suppressBlankEmpty=false",
  "-c", "diff.submodule=short", "-c", "diff.ignoreSubmodules=none", "-c", "diff.srcPrefix=a/", "-c", "diff.dstPrefix=b/", "-c", "color.diff=false", "-c", "color.ui=false",
];
const SAFE_HOST = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const WEB_REMOTE = /^(?:https?|ssh|git):\/\/(?:[^/@\s]*@)?([^/:\s]+)(?::(\d+))?\/(.+)$/i;
const SCP_REMOTE = /^(?:[^/@\s]+@)?([^/:\s]+):(?!\/)(.+)$/;
const TIMEOUT_MS = 60000;
const MAX_BUFFER = 64 * 1024 * 1024;

/** @param {string} text @returns {string} the text without the user, password or query of any URL */
function redact(text) {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)(?:[^/\s'"@]*|[^/\s'"@:]+:[^\s'"@]*)@/gi, "$1")
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s'"?]*)\?[^\s'"]*/gi, "$1?<redacted>");
}

/**
 * @param {string[]} args runs git without a shell or prompts, on the real objects (no replace refs), taking no optional lock and fetching no missing blob
 * @param {Buffer | string} [input] what git reads from stdin; none by default
 * @param {BufferEncoding | "buffer"} [encoding]
 */
function tryGit(args, input, encoding = "utf8") {
  return spawnSync("git", args, {
    encoding,
    input,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    timeout: TIMEOUT_MS,
    maxBuffer: MAX_BUFFER,
  });
}

/** @param {...string} args @returns {string} stdout; throws when git fails */
function git(...args) {
  const res = tryGit(args);
  if (res.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${redact(res.error?.message ?? res.stderr.trim())}`);
  }
  return res.stdout;
}

/** @param {string} ref @returns {boolean} whether the ref names a commit here */
function hasCommit(ref) {
  return tryGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).status === 0;
}

/** @param {Report} report fills the untracked files and blocks on tracked changes */
function readTree(report) {
  const entries = git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames").split("\0").filter(Boolean);
  const untracked = entries.filter((entry) => entry.startsWith("?? ")).map((entry) => entry.slice(3));
  const own = untracked.filter((file) => !STATE_DIRS.some((dir) => file.startsWith(dir)));
  report.untracked = own.slice(0, MAX_UNTRACKED);
  report.untrackedTotal = own.length;
  if (untracked.length < entries.length) report.blockers.push("uncommitted changes");
}

/** @returns {string | null} the default branch of origin, read from the remote itself */
function originDefault() {
  return git("ls-remote", "--symref", "origin", "HEAD").match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1] ?? null;
}

/** @param {string} branch @returns {boolean} whether origin has exactly this branch */
function onOrigin(branch) {
  const ref = `refs/heads/${branch}`;
  return git("ls-remote", "--heads", "origin", ref).split("\n").some((line) => line.split("\t")[1] === ref);
}

/**
 * @param {Report} report
 * @param {string | null} requested the branch given with --base
 * @returns {string | null} the ref to compare with, or null once a blocker says why there is none
 */
function resolveBase(report, requested) {
  const fallback = report.origin ? originDefault() : (LOCAL_BASES.find((name) => hasCommit(`refs/heads/${name}`)) ?? null);
  const base = requested ?? fallback;
  if (base === null) {
    report.blockers.push("cannot determine the base branch; pass --base");
    return null;
  }
  if (!SAFE_BRANCH.test(base)) {
    report.blockers.push("unsafe base branch name");
    return null;
  }
  report.base = base;
  if (report.branch === base || report.branch === fallback) {
    report.blockers.push("the current branch is the base or the default branch");
  }
  return report.origin ? fetchBase(report, base) : localBase(report, base);
}

/**
 * Updates only the remote-tracking ref of the base and the objects it needs: `--refmap=` keeps a configured refspec
 * away from local branches and `--no-write-fetch-head` leaves a FETCH_HEAD the user may be about to merge.
 * @param {Report} report @param {string} base @returns {string | null}
 */
function fetchBase(report, base) {
  if (!onOrigin(base)) {
    report.blockers.push(`base ${base} is not a branch of origin`);
    return null;
  }
  const ref = `refs/remotes/origin/${base}`;
  git("fetch", "--quiet", "--refmap=", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "origin", `+refs/heads/${base}:${ref}`);
  return ref;
}

/** @param {Report} report @param {string} base @returns {string | null} */
function localBase(report, base) {
  const ref = `refs/heads/${base}`;
  if (hasCommit(ref)) return ref;
  report.blockers.push(`base ${base} is not a local branch`);
  return null;
}

/** @param {Report} report @param {string} ref the base; fills the commits ahead of it, oldest first */
function readCommits(report, ref) {
  const log = git("log", "--no-show-signature", "--reverse", "-z", "--format=%H%x09%s", `${ref}..HEAD`);
  report.commits = log.split("\0").filter(Boolean).map((entry) => {
    const [sha, ...subject] = entry.split("\t");
    return { sha, subject: subject.join("\t"), diffHash: null };
  });
  if (report.commits.length === 0) report.blockers.push(`no commits ahead of ${report.base}`);
}

/**
 * @param {string[]} revisions what `git diff` compares
 * @returns {string | null} what `git diff <revisions> | git hash-object --stdin` prints with git's default settings, null when git fails
 */
function hashDiff(revisions) {
  const diff = tryGit([...DIFF_DEFAULTS, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-relative", `-O${devNull}`, ...revisions], undefined, "buffer");
  if (diff.status !== 0) return null;
  const hash = tryGit(["hash-object", "--stdin"], diff.stdout);
  return hash.status === 0 ? hash.stdout.trim() : null;
}

/** @param {string} ref @returns {number | null} the lines added and deleted between the base and HEAD (a binary file counts none), null without a merge base */
function countChangedLines(ref) {
  const res = tryGit(["diff", "--numstat", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-relative", `${ref}...HEAD`]);
  if (res.status !== 0) return null;
  return res.stdout.split("\n").filter(Boolean).reduce((sum, line) => sum + line.split("\t").slice(0, 2).reduce((pair, count) => pair + (Number(count) || 0), 0), 0);
}

/**
 * @param {Report} report @param {string} ref the hashes that `review-audit` records, for this branch and each commit ahead
 * @param {number} [budgetMs] how long the single-commit hashes may take together
 */
function readReview(report, ref, budgetMs = REVIEW_BUDGET_MS) {
  const deadline = Date.now() + budgetMs;
  report.commits.forEach((commit, index) => {
    if (index < MAX_HASHED && Date.now() < deadline) commit.diffHash = hashDiff([`${commit.sha}^`, commit.sha]);
  });
  report.branchHash = hashDiff([`${ref}...HEAD`]);
  report.changedLines = countChangedLines(ref);
}

/** @param {Report} report lists the pull request templates of the committed tree; only regular files are safe to read */
function readTemplates(report) {
  for (const entry of git("ls-tree", "-r", "-z", "--full-tree", "HEAD").split("\0").filter(Boolean)) {
    const file = entry.slice(entry.indexOf("\t") + 1);
    if (!TEMPLATE_PATH.test(file)) continue;
    (/^100(644|755) /.test(entry) && SAFE_TEMPLATE_PATH.test(file) ? report.templates : report.refusedTemplates).push(file);
  }
  report.templates.sort();
  report.refusedTemplates.sort();
}

/** @param {string} file a repository path @returns {boolean} whether the path alone says it holds a secret */
function isSecretPath(file) {
  const directories = file.toLowerCase().split("/");
  const name = directories.pop() ?? "";
  if (SECRET_SUFFIXES.some((suffix) => `/${file.toLowerCase()}`.endsWith(`/${suffix}`))) return true;
  return directories.includes(SECRET_DIRECTORY) || (SECRET_NAME.test(name) && !HARMLESS_NAME.test(name));
}

/**
 * A push sends history, so every commit ahead counts, not only the final tree. Deletions are left out:
 * removing a secret that the base already has sends nothing new. The flags keep git config from hiding a path.
 * `--no-renames` also stops git from reading file contents, which is slow and downloads blobs in a partial clone.
 * @param {Report} report @param {string} ref the base
 */
function readSecrets(report, ref) {
  const paths = git(
    "log", "--no-show-signature", "--root", "--no-relative", "--no-renames", "--diff-filter=d",
    "--diff-merges=dense-combined", "--name-only", "--format=", "-z", `${ref}..HEAD`,
  );
  report.secrets = [...new Set(paths.split("\0").filter(isSecretPath))].sort();
  if (report.secrets.length > 0) report.blockers.push("secret file in the commits to push");
}

/** @param {string} alias the host of an ssh remote @returns {string} the real host: an alias of ~/.ssh/config resolves through ssh itself */
function resolveHost(alias) {
  const res = spawnSync("ssh", ["-G", alias], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: TIMEOUT_MS });
  return res.status === 0 ? (res.stdout.match(/^hostname (\S+)$/m)?.[1] ?? alias) : alias;
}

/**
 * @param {string} url a remote URL of any form git accepts
 * @returns {string | null} `https://host/owner/name` without credentials or `.git`, or null for a local path or an unsafe host
 */
function hostedUrl(url) {
  const parts = parseRemote(url);
  if (parts === null) return null;
  const host = (/^https?:/i.test(url) ? parts.host : resolveHost(parts.host)).toLowerCase();
  return SAFE_HOST.test(host) ? `https://${host}/${parts.name}` : null;
}

/**
 * @param {string} url a remote URL of any form git accepts
 * @returns {{ host: string, port: string, name: string } | null} its parts when the host and the `owner/name` path are plain, else null
 */
function parseRemote(url) {
  const found = url.match(WEB_REMOTE) ?? [null, ...(url.match(SCP_REMOTE)?.slice(1, 3) ?? []).flatMap((part, index) => (index === 0 ? [part, ""] : [part]))];
  if (found.length < 4 || !SAFE_HOST.test(found[1] ?? "")) return null;
  let end = found[3].length;
  while (end > 0 && found[3][end - 1] === "/") end -= 1;
  const name = found[3].slice(0, end).replace(/\.git$/, "");
  const plain = REPO_NAME.test(name) && !name.split("/").some((segment) => segment === "." || segment === "..");
  return plain ? { host: found[1], port: found[2] ?? "", name } : null;
}

/** @param {string} url @returns {string} what identifies the repository: its hosted URL and explicit port, else the URL itself */
function remoteIdentity(url) {
  const hosted = hostedUrl(url);
  return hosted === null ? url : `${hosted}:${parseRemote(url)?.port ?? ""}`;
}

/** @param {Report} report fills the repository of origin and blocks when a push URL leads elsewhere */
function readRemote(report) {
  const fetchUrl = git("remote", "get-url", "origin").trim();
  const pushUrls = git("remote", "get-url", "--push", "--all", "origin").split("\n").filter(Boolean);
  report.repo = hostedUrl(fetchUrl);
  if (new Set([fetchUrl, ...pushUrls].map(remoteIdentity)).size > 1) {
    report.blockers.push("a push URL of origin names another repository");
  }
}

/** @param {string[]} args @returns {any} the JSON gh prints, or null when gh is missing, logged out or fails */
function ghJson(args) {
  const env = { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  const res = spawnSync("gh", args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"], timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER });
  try {
    return res.status === 0 ? JSON.parse(res.stdout) : null;
  } catch {
    return null;
  }
}

/** @param {Report} report @param {string} reason @param {boolean} [fork] */
function cannotPublish(report, reason, fork = false) {
  report.publish = { possible: false, reason, fork };
}

/**
 * Asks gh about the repository of origin only. A pull request from a fork never counts as the branch's own.
 * @param {Report} report the branch, base and repo must be set
 */
function readPullRequest(report) {
  const prs = ghJson(["pr", "list", "--repo", `${report.repo}`, "--head", `${report.branch}`, "--state", "open", "--json", "number,body,baseRefName,isDraft,isCrossRepository"]);
  if (prs === null) return cannotPublish(report, "gh is missing or not logged in");
  /** @type {{ number: number, body: string, baseRefName: string, isDraft: boolean, isCrossRepository: boolean }[]} */
  const own = prs.filter((/** @type {{ isCrossRepository: boolean }} */ pr) => !pr.isCrossRepository);
  const mine = own.find((pr) => pr.baseRefName === report.base) ?? null;
  if (mine === null && own.length > 0) {
    report.blockers.push(`open pull request #${own[0].number} targets ${own[0].baseRefName}, not ${report.base}`);
    return cannotPublish(report, "blockers stop the pull request");
  }
  report.pullRequest = mine && { number: mine.number, body: mine.body, isDraft: mine.isDraft };
}

/**
 * Decides whether a pull request can be opened or updated and prints the one push command allowed.
 * @param {Report} report
 */
function readPublish(report) {
  report.publish = { possible: true, reason: "", fork: false };
  if (report.blockers.length > 0) return cannotPublish(report, "blockers stop the pull request");
  if (!report.origin) return cannotPublish(report, "no origin remote");
  if (report.repo === null) {
    cannotPublish(report, "origin is not a hosted repository");
  } else {
    const view = ghJson(["repo", "view", report.repo, "--json", "isFork,parent"]);
    if (view === null) cannotPublish(report, "gh is missing or not logged in");
    else readPullRequest(report);
    if (report.publish.possible && view?.isFork) {
      report.publish = { possible: true, fork: true, reason: `origin is a fork of ${view.parent?.nameWithOwner ?? "its parent"}: a pull request opens inside the fork` };
    }
  }
  if (report.blockers.length === 0) report.push = `git push --no-follow-tags --recurse-submodules=check -u origin refs/heads/${report.branch}:refs/heads/${report.branch}`;
}

/**
 * Reads the state of the current branch. It writes only the remote-tracking ref of the base and fetched objects.
 * @param {string | null} requested the branch given with --base
 * @returns {Report}
 */
function inspect(requested) {
  /** @type {Report} */
  const report = {
    branch: null, base: null, origin: false, commits: [], branchHash: null, changedLines: null, templates: [], refusedTemplates: [], untracked: [], untrackedTotal: 0, secrets: [], repo: null,
    publish: { possible: false, reason: "blockers stop the pull request", fork: false }, pullRequest: null, push: null, blockers: [],
  };
  report.origin = git("remote").split("\n").includes("origin");
  // Only git's newline is removed: trim() would also drop characters such as U+00A0 and name another branch.
  const branch = git("branch", "--show-current").replace(/\n$/, "");
  if (!SAFE_BRANCH.test(branch)) {
    report.blockers.push("unsafe branch name or detached HEAD");
    return report;
  }
  report.branch = branch;
  readTree(report);
  if (report.origin) readRemote(report);
  const ref = resolveBase(report, requested);
  if (ref !== null) {
    readCommits(report, ref);
    readReview(report, ref);
    readTemplates(report);
    readSecrets(report, ref);
  }
  readPublish(report);
  return report;
}

/** @param {string[]} argv @returns {number} 0 when the report was printed, even with blockers */
function main(argv) {
  const named = argv.length === 2 && argv[0] === "--base";
  if (argv.length > 0 && !named) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    process.stdout.write(`${JSON.stringify(inspect(named ? argv[1] : null), null, 2)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`preflight: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { hostedUrl, remoteIdentity, readPublish, readReview };
