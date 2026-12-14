"use strict";

/**
 * Policy matcher shared by every guard (Pi extension, Claude Code hook). guard/build.js copies this
 * file beside each of them, because each is deployed on its own.
 *
 * Best effort, not a sandbox: a command built through an interpreter (`python -c`) is not seen.
 *
 * The command parsing below adapts ideas from gentle-shell (lib/destructive-command-guard.ts):
 *
 * MIT License, Copyright (c) 2025 Mario Zechner
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
 * associated documentation files (the "Software"), to deal in the Software without restriction,
 * including without limitation the rights to use, copy, modify, merge, publish, distribute,
 * sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
 * NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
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

/**
 * Words of one shell segment, without leading VAR=value assignments.
 * @param {string} segment
 * @returns {string[]}
 */
function wordsOf(segment) {
  const words = segment.trim().split(/\s+/).filter(Boolean).map(unquote);
  while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
  return words;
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

/** @param {string} command @returns {string[][]} */
function segmentsOf(command) {
  return command.split(SEGMENT_SEPARATORS).map(wordsOf).filter((words) => words.length > 0);
}

const MAX_DEPTH = 4;
const MAX_WRAPPERS = 16;
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const RESERVED_WORDS = new Set(["then", "else", "elif", "do", "{", "!", "if", "while", "until"]);
/** Commands that run their arguments, mapped to the options that take a value of their own. */
const WRAPPERS = new Map([
  ["env", ["-u", "--unset", "-C", "--chdir"]],
  ["sudo", ["-u", "-g", "-h", "-p", "-C", "-D", "--user", "--group", "--host", "--prompt", "--chdir"]],
  ["command", []],
  ["exec", []],
  ["nohup", []],
  ["timeout", ["-s", "--signal", "-k", "--kill-after"]],
  ["xargs", ["-n", "-I", "-P", "--max-args", "--replace", "--max-procs"]],
]);
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
/**
 * Commands that cannot execute their arguments, written without a path. A missing entry costs a
 * question, never a bypass.
 */
const DATA_COMMANDS = new Set(["echo", "grep", "egrep", "fgrep", "cat", "head", "tail", "wc", "ls"]);
/** Expansions, escapes, redirections and grouping: the parser is not trusted to read any of them. */
const UNMODELLED_SYNTAX = /[$`\\<>(){}[\]]/;
/** @type {ShellRule} */
const TOO_DEEP = { command: [], decision: "ask", reason: "Command nested too deeply to check: it requires explicit human confirmation." };

/**
 * @typedef {Object} Segment
 * @property {string[]} words quotes removed, redirections kept as words
 * @property {{body: string, expands: boolean}[]} heredocs
 *
 * @typedef {Object} Parsed
 * @property {Segment[]} segments every simple command, those inside substitutions included
 * @property {boolean} balanced every quote, substitution and heredoc is closed
 * @property {boolean} tooDeep something is nested past MAX_DEPTH and was not read
 */

/**
 * Collects the `$(...)` and backtick substitutions of an unquoted heredoc body, where quotes are text.
 * @param {string} body @param {Parsed} out @param {number} depth
 */
function scanExpansions(body, out, depth) {
  for (let at = 0; at < body.length; at++) {
    if (body[at] === "\\") at++;
    else if (body[at] === "`") at = scanBackticks(body, at, out, depth);
    else if (body[at] === "$" && body[at + 1] === "(") at = scanList(body, at + 2, ")", out, depth + 1);
  }
}

/** @param {string} text @param {number} open index of the opening backtick @param {Parsed} out @param {number} depth @returns {number} index of the closing one */
function scanBackticks(text, open, out, depth) {
  let end = open + 1;
  while (end < text.length && text[end] !== "`") end += text[end] === "\\" ? 2 : 1;
  if (end >= text.length) out.balanced = false;
  else if (depth >= MAX_DEPTH) out.tooDeep = true;
  else scanList(text.slice(open + 1, end).replace(/\\([\\$`])/g, "$1"), 0, "", out, depth + 1);
  return end;
}

/**
 * Splits a command list into simple commands, honouring quotes, comments, heredocs and substitutions.
 * @param {string} text @param {number} start @param {string} closer `)` inside `$(...)`, else empty
 * @param {Parsed} out @param {number} depth
 * @returns {number} index of the closer, or the length of the text
 */
function scanList(text, start, closer, out, depth) {
  if (depth > MAX_DEPTH) {
    out.tooDeep = true;
    return text.length;
  }
  /** @type {Segment} */
  let segment = { words: [], heredocs: [] };
  /** @type {{owner: Segment, delimiter: string, expands: boolean, stripsTabs: boolean}[]} */
  let pending = [];
  /** @type {string | null} */
  let word = null;
  let quoted = false;
  let heredocOperator = "";
  let parentheses = 0;

  const add = (chunk) => {
    word = (word ?? "") + chunk;
  };
  const endWord = () => {
    if (word === null) return;
    if (heredocOperator) {
      pending.push({ owner: segment, delimiter: word, expands: !quoted, stripsTabs: heredocOperator === "<<-" });
      heredocOperator = "";
    } else segment.words.push(word);
    word = null;
    quoted = false;
  };
  const endSegment = () => {
    endWord();
    if (segment.words.length > 0) out.segments.push(segment);
    segment = { words: [], heredocs: [] };
  };
  /** @param {number} at index of the newline that ends the heredoc's line @returns {number} */
  const readHeredocs = (at) => {
    let cursor = at + 1;
    for (const heredoc of pending) {
      const lines = [];
      let closed = false;
      while (!closed && cursor < text.length) {
        const newline = text.indexOf("\n", cursor);
        const line = text.slice(cursor, newline < 0 ? text.length : newline);
        cursor = newline < 0 ? text.length : newline + 1;
        closed = (heredoc.stripsTabs ? line.replace(/^\t+/, "") : line) === heredoc.delimiter;
        if (!closed) lines.push(line);
      }
      if (!closed) out.balanced = false;
      const body = lines.join("\n");
      heredoc.owner.heredocs.push({ body, expands: heredoc.expands });
      if (heredoc.expands) scanExpansions(body, out, depth);
    }
    pending = [];
    return cursor - 1;
  };

  let i = start;
  for (; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") {
      if (text[i + 1] !== "\n") add(text[i + 1] ?? "");
      quoted = true;
      i++;
    } else if (char === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) out.balanced = false;
      add(text.slice(i + 1, end < 0 ? text.length : end));
      quoted = true;
      i = end < 0 ? text.length : end;
    } else if (char === '"') {
      add("");
      quoted = true;
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\" && '"\\$`\n'.includes(text[i + 1] ?? "x")) add(text[++i] === "\n" ? "" : text[i]);
        else if (text[i] === "`") i = scanBackticks(text, i, out, depth);
        else if (text[i] === "$" && text[i + 1] === "(") {
          i = scanList(text, i + 2, ")", out, depth + 1);
        } else add(text[i]);
      }
      if (i >= text.length) out.balanced = false;
    } else if (char === "`") {
      add("");
      i = scanBackticks(text, i, out, depth);
    } else if (char === "$" && text[i + 1] === "(") {
      add("");
      i = scanList(text, i + 2, ")", out, depth + 1);
    } else if (char === "#" && word === null) {
      const newline = text.indexOf("\n", i);
      i = (newline < 0 ? text.length : newline) - 1;
    } else if (char === "<" && text[i + 1] === "<" && text[i + 2] !== "<" && text[i - 1] !== "<") {
      endWord();
      heredocOperator = text[i + 2] === "-" ? "<<-" : "<<";
      i += heredocOperator.length - 1;
    } else if (char === " " || char === "\t") {
      endWord();
    } else if ((char === "&" && (text[i - 1] === ">" || text[i - 1] === "<" || text[i + 1] === ">")) || (char === "|" && text[i - 1] === ">")) {
      add(char);
    } else if (";&|\n".includes(char)) {
      endSegment();
      if (char === "\n" && pending.length > 0) i = readHeredocs(i);
    } else if (char === "(") {
      parentheses++;
      endSegment();
    } else if (char === ")") {
      if (parentheses === 0 && closer === ")") break;
      parentheses--;
      endSegment();
    } else add(char);
  }
  endSegment();
  if (closer && i >= text.length) out.balanced = false;
  return i;
}

/** @param {string} command @param {number} depth @returns {Parsed} */
function parse(command, depth) {
  /** @type {Parsed} */
  const out = { segments: [], balanced: true, tooDeep: false };
  scanList(command, 0, "", out, depth);
  return out;
}

/** @param {string[]} words @returns {string[]} `git -C dir reset` read as `git reset` */
function withoutGitOptions(words) {
  if (executableOf(words[0]) !== "git") return words;
  let at = 1;
  while (at < words.length && words[at].startsWith("-")) at += GIT_VALUE_OPTIONS.has(words[at]) ? 2 : 1;
  return [words[0], ...words.slice(at)];
}

/**
 * The commands a simple command runs: itself, what each wrapper runs, and the script a shell or
 * `eval` is handed.
 * @param {Segment} segment @param {number} depth
 * @returns {{commands: string[][], tooDeep: boolean}}
 */
function commandsRun(segment, depth) {
  const { words } = segment;
  const commands = [];
  let at = 0;
  let wrappers = 0;
  while (at < words.length) {
    if (RESERVED_WORDS.has(words[at]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at])) {
      at++;
      continue;
    }
    const name = executableOf(words[at]);
    const valueOptions = WRAPPERS.get(name);
    if (!valueOptions) break;
    if (++wrappers > MAX_WRAPPERS) return { commands, tooDeep: true };
    commands.push(words.slice(at));
    at++;
    while (at < words.length && words[at].startsWith("-")) {
      const option = words[at++];
      if (option === "--") break;
      if (valueOptions.includes(option)) at++;
    }
    if (name === "timeout") at++;
  }
  const rest = words.slice(at);
  if (rest.length === 0) return { commands, tooDeep: false };
  commands.push(withoutGitOptions(rest));

  const name = executableOf(rest[0]);
  const scripts = [];
  if (name === "eval") scripts.push(rest.slice(1).join(" "));
  if (SHELLS.has(name)) {
    const flag = rest.findIndex((arg) => /^-[a-z]+$/.test(arg) && arg.includes("c"));
    if (flag > 0 && rest[flag + 1] !== undefined) scripts.push(rest[flag + 1]);
    scripts.push(...segment.heredocs.map((heredoc) => heredoc.body));
  }
  let tooDeep = false;
  for (const script of scripts) {
    const inner = commandsIn(parse(script, depth + 1), depth + 1);
    commands.push(...inner.commands);
    tooDeep ||= inner.tooDeep;
  }
  return { commands, tooDeep };
}

/** @param {Parsed} parsed @param {number} depth @returns {{commands: string[][], tooDeep: boolean}} */
function commandsIn(parsed, depth) {
  const commands = [];
  let { tooDeep } = parsed;
  if (depth > MAX_DEPTH) return { commands, tooDeep: true };
  for (const segment of parsed.segments) {
    const run = commandsRun(segment, depth);
    for (const words of run.commands) commands.push(words);
    tooDeep ||= run.tooDeep;
  }
  return { commands, tooDeep };
}

/**
 * True when the command is plain words and quotes, and every part of it only reads, prints or
 * commits them, so a dangerous spelling inside it is text.
 * @param {string} command @param {Parsed} parsed @returns {boolean}
 */
function isProse(command, parsed) {
  if (UNMODELLED_SYNTAX.test(command) || !parsed.balanced || parsed.tooDeep) return false;
  return parsed.segments.every(({ words: [name, subcommand] }) => DATA_COMMANDS.has(name) || (name === "git" && subcommand === "commit"));
}

/**
 * @typedef {Object} ShellRule
 * @property {string[]} command
 * @property {string[]} [anyOf]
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

  /** @param {string[]} words @returns {boolean} */
  const readsSecretFile = ([first, ...args]) => policy.secrets.readers.includes(executableOf(first)) && args.some(isSecretPath);

  /** @param {string} command @returns {boolean} */
  function readsSecret(command) {
    return segmentsOf(command).some(readsSecretFile) || commandsIn(parse(command, 0), 0).commands.some(readsSecretFile);
  }

  /** @param {string[][]} commands @returns {ShellRule | undefined} */
  function firstRule(commands) {
    for (const words of commands) {
      for (const rule of policy.shell) {
        const matchesCommand = rule.command.every(
          (token, index) => (index === 0 ? executableOf(words[0]) : words[index]) === token,
        );
        if (!matchesCommand) continue;
        const rest = words.slice(rule.command.length);
        if (!rule.anyOf || rest.some((word) => rule.anyOf.includes(word))) return rule;
      }
    }
    return undefined;
  }

  /**
   * The parsed commands first, then a plain split of the raw text, which also sees what quotes hide
   * from the parser (`ssh host "a; rm -rf x"`). The split is skipped only for a command that is
   * plainly text.
   *
   * @param {string} command
   * @returns {ShellRule | undefined} the first policy rule the command hits
   */
  function ruleHit(command) {
    const parsed = parse(command, 0);
    const run = commandsIn(parsed, 0);
    const hit = firstRule(run.commands);
    if (hit) return hit;
    if (run.tooDeep) return TOO_DEEP;
    return isProse(command, parsed) ? undefined : firstRule(segmentsOf(command));
  }

  return { isSecretPath, readsSecret, ruleHit };
}

module.exports = { createMatcher };
