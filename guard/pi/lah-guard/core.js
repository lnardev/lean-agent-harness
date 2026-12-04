"use strict";

/**
 * Policy matcher shared by every guard (Pi extension, Claude Code hook). guard/build.js copies this
 * file beside each of them, because each is deployed on its own.
 *
 * Best effort, not a sandbox: a command built through an interpreter (`python -c`) is not seen.
 */

const path = require("node:path");

const SEGMENT_SEPARATORS = /&&|\|\||[;|\n]/;

/**
 * Case-insensitive: the default macOS and Windows file systems open `.ENV` as `.env`.
 *
 * @param {string} pattern glob where `*` stands for any run of characters inside one path segment
 * @returns {RegExp}
 */
function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
  return new RegExp(`^${escaped}$`, "i");
}

/** @param {string} word @returns {string} */
function unquote(word) {
  return word.replace(/^['"]+|['"]+$/g, "");
}

/** Wrappers that run the next command; each lists the flags that take a value of their own. */
const WRAPPERS = {
  env: ["-u", "-C", "-S"],
  command: [],
  builtin: [],
  exec: ["-a"],
  nohup: [],
  time: [],
  nice: ["-n"],
  xargs: ["-n", "-I", "-L", "-P", "-s", "-d", "-E", "-a"],
};

const GIT_GLOBALS_WITH_VALUE = ["-C", "-c"];

/** @param {string[]} words @returns {string[]} words without leading VAR=value assignments */
function withoutAssignments(words) {
  let start = 0;
  while (start < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[start])) start += 1;
  return words.slice(start);
}

/**
 * `env FOO=1 nice -n 5 rm` runs `rm`: drops each wrapper with its flags and assignments.
 * @param {string[]} words
 * @returns {string[]}
 */
function withoutWrappers(words) {
  let rest = withoutAssignments(words);
  while (rest.length > 0 && Object.hasOwn(WRAPPERS, executableOf(rest[0]))) {
    const valueFlags = WRAPPERS[executableOf(rest[0])];
    let index = 1;
    while (index < rest.length && /^-|^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[index])) {
      index += valueFlags.includes(rest[index]) ? 2 : 1;
    }
    rest = withoutAssignments(rest.slice(index));
  }
  return rest;
}

/**
 * `git -C dir -c k=v reset --hard` is `git reset --hard`.
 * @param {string[]} words
 * @returns {string[]}
 */
function withoutGitGlobals(words) {
  if (words.length === 0 || executableOf(words[0]) !== "git") return words;
  let index = 1;
  while (index < words.length) {
    const word = words[index];
    if (GIT_GLOBALS_WITH_VALUE.includes(word)) index += 2;
    else if (/^--(git-dir|work-tree|namespace)=|^--no-pager$/.test(word)) index += 1;
    else break;
  }
  return [words[0], ...words.slice(index)];
}

/**
 * Words of one shell segment: redirections split off (`cat<.env`), a leading backslash dropped
 * (`\rm`), wrappers, assignments and git global options removed.
 * @param {string} segment
 * @returns {string[]}
 */
function wordsOf(segment) {
  const spaced = segment.replace(/[<>]/g, " $& ");
  const words = spaced.trim().split(/\s+/).filter(Boolean).map(unquote);
  const unwrapped = withoutWrappers(words);
  if (unwrapped.length > 0) unwrapped[0] = unwrapped[0].replace(/^\\/, "");
  return withoutGitGlobals(unwrapped);
}

/**
 * The executable a shell word runs: `/bin/CAT` is `cat` (the default macOS and Windows file systems ignore case).
 * @param {string} word
 * @returns {string}
 */
function executableOf(word) {
  return path.basename(word).toLowerCase();
}

const BRACE_GROUP = /\{([^{}]*)\}/;
const MAX_BRACE_VARIANTS = 256;

/**
 * Shell brace expansion, so `*.{env,pem}` and `{.env,x}` are checked as the names they stand for.
 * Growth is exponential in the number of groups, so past MAX_BRACE_VARIANTS it gives up.
 *
 * @param {string} text
 * @returns {string[] | null} the expanded names, or null when there are too many to check
 */
function expandBraces(text) {
  let variants = [text];
  for (;;) {
    const next = [];
    let expanded = false;
    for (const variant of variants) {
      const group = BRACE_GROUP.exec(variant);
      if (!group) {
        next.push(variant);
        continue;
      }
      expanded = true;
      const [whole, alternatives] = group;
      for (const alternative of alternatives.split(",")) {
        next.push(variant.slice(0, group.index) + alternative + variant.slice(group.index + whole.length));
      }
      if (next.length > MAX_BRACE_VARIANTS) return null;
    }
    if (!expanded) return next;
    variants = next;
  }
}

/**
 * @param {string} word an argument
 * @param {string} flag a policy flag
 * @returns {boolean} true when the word is the flag, or a short-flag cluster holding all its letters
 */
function hasFlag(word, flag) {
  if (word === flag) return true;
  if (!/^-[A-Za-z]+$/.test(flag) || !/^-[A-Za-z]+$/.test(word)) return false;
  return [...flag.slice(1)].every((letter) => word.includes(letter));
}

/** @param {string} command @returns {string[][]} */
function segmentsOf(command) {
  return command.split(SEGMENT_SEPARATORS).map(wordsOf).filter((words) => words.length > 0);
}

/**
 * @typedef {Object} ShellRule
 * @property {string[]} command
 * @property {string[]} [anyOf] flags; a short flag (`-r`) also matches inside a cluster (`-rfv`), a long one must be exact
 * @property {string[]} [anyPrefix] an argument starting with one of these hits the rule (`+main` forces a push)
 * @property {"ask" | "deny"} decision
 * @property {string} reason
 *
 * @typedef {Object} Policy
 * @property {{basenames: string[], except: string[], directories: string[], readers: string[]}} secrets
 * @property {ShellRule[]} shell
 */

/**
 * @param {Policy} policy
 * @returns {{isSecretPath: (filePath: string) => boolean, readsSecret: (command: string) => boolean, ruleHit: (command: string) => ShellRule | undefined}}
 */
function createMatcher(policy) {
  const secretBasenames = policy.secrets.basenames.map(globToRegExp);
  const allowedBasenames = policy.secrets.except.map(globToRegExp);
  const secretDirectories = policy.secrets.directories.map((name) => name.toLowerCase());

  /** @param {string} filePath @returns {boolean} */
  function isSecretName(filePath) {
    const base = path.basename(filePath);
    if (allowedBasenames.some((pattern) => pattern.test(base))) return false;
    if (secretBasenames.some((pattern) => pattern.test(base))) return true;
    return filePath.split("/").some((part) => secretDirectories.includes(part.toLowerCase()));
  }

  /** @param {string} filePath @returns {boolean} */
  function isSecretPath(filePath) {
    const names = expandBraces(filePath);
    return names === null || names.some(isSecretName);
  }

  /** @param {string} command @returns {boolean} */
  function readsSecret(command) {
    return segmentsOf(command).some(
      ([first, ...args]) => policy.secrets.readers.includes(executableOf(first)) && args.some(isSecretPath),
    );
  }

  /**
   * @param {ShellRule} rule
   * @param {string[]} rest arguments after the rule's command tokens
   * @returns {boolean}
   */
  function matchesArguments(rule, rest) {
    if (!rule.anyOf && !rule.anyPrefix) return true;
    const flags = rest.includes("--") ? rest.slice(0, rest.indexOf("--")) : rest;
    const flagHit = (rule.anyOf ?? []).some((flag) => flags.some((word) => hasFlag(word, flag)));
    const prefixHit = (rule.anyPrefix ?? []).some((prefix) => rest.some((word) => word.length > prefix.length && word.startsWith(prefix)));
    return flagHit || prefixHit;
  }

  /**
   * @param {string} command
   * @returns {ShellRule | undefined} the first policy rule the command hits
   */
  function ruleHit(command) {
    for (const words of segmentsOf(command)) {
      for (const rule of policy.shell) {
        const matchesCommand = rule.command.every(
          (token, index) => (index === 0 ? executableOf(words[0]) : words[index]) === token,
        );
        if (matchesCommand && matchesArguments(rule, words.slice(rule.command.length))) return rule;
      }
    }
    return undefined;
  }

  return { isSecretPath, readsSecret, ruleHit };
}

module.exports = { createMatcher };
