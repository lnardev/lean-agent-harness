"use strict";

/**
 * `lah doctor`: a read-only diagnosis of what a Claude Code session loads from ~/.claude and from the
 * project. It prints findings with an action each and never writes. File contents are never printed:
 * settings.json may hold secrets and a project's skills are untrusted.
 */

const fs = require("node:fs");
const path = require("node:path");

const HARNESS_RULES = "Single source of truth for all coding agents";
const LARGEST = 5;

/** @typedef {{ warning: string, action: string }} Finding */
/** @typedef {{ name: string, dir: string, real: string, text: string }} Skill */

/** @param {string} value @returns {string} value without control characters, safe to print */
const printable = (value) => value.replace(/\p{Cc}/gu, "?");

/**
 * @param {string} file
 * @returns {string | null} null when there is no such regular file (a FIFO or device would hang the read)
 * @throws when the file exists and cannot be read
 */
function readText(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(err.code)) return null;
    throw err;
  }
  return stat.isFile() ? fs.readFileSync(file, "utf8") : null;
}

/**
 * @param {string} root a `skills` directory
 * @returns {{ skills: Skill[], broken: string[] }} the skills in it and the links that lead nowhere
 */
function scanSkills(root) {
  let names;
  try {
    names = fs.readdirSync(root).filter((name) => !name.startsWith(".")).sort();
  } catch (err) {
    if (["ENOENT", "ENOTDIR"].includes(err.code)) return { skills: [], broken: [] };
    throw err;
  }
  const skills = [];
  const broken = [];
  for (const name of names) {
    const dir = path.join(root, name);
    const text = readText(path.join(dir, "SKILL.md"));
    if (text !== null) skills.push({ name, dir, real: fs.realpathSync(dir), text });
    else if (fs.lstatSync(dir).isSymbolicLink() && !fs.existsSync(dir)) broken.push(dir);
  }
  return { skills, broken };
}

/** @param {string} text @returns {string} the frontmatter block, empty when there is none */
function frontmatter(text) {
  return /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? "";
}

/**
 * @param {string} block frontmatter
 * @returns {string} the description, with its continuation or block lines folded into one
 */
function description(block) {
  const lines = block.split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith("description:"));
  if (at === -1) return "";
  const first = lines[at].slice("description:".length).trim();
  const parts = /^[>|][+-]?$/.test(first) ? [] : [first];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== "" && !/^\s/.test(line)) break;
    parts.push(line.trim());
  }
  return parts.filter(Boolean).join(" ").replace(/^(["'])([\s\S]*)\1$/, "$2");
}

/**
 * @param {Skill[]} skills personal ones first: they take precedence over a project skill of the same name
 * @returns {{ name: string, bytes: number }[]} what each model-invocable description costs, largest first
 */
function standingCosts(skills) {
  const seen = new Set();
  const costs = [];
  for (const { name, real, text } of skills) {
    if (seen.has(name) || seen.has(real)) continue;
    seen.add(name).add(real);
    const block = frontmatter(text);
    if (/^disable-model-invocation:\s*true\s*$/m.test(block)) continue;
    costs.push({ name, bytes: Buffer.byteLength(description(block)) });
  }
  return costs.sort((a, b) => b.bytes - a.bytes);
}

/** @param {string} text @returns {string} a skill file without the `model:` line that `lah models` writes */
function withoutModel(text) {
  const block = frontmatter(text);
  return block === "" ? text : text.replace(block, () => block.replace(/^model:.*(\r?\n|$)/gm, "").trimEnd());
}

/**
 * Only the files the package ships are compared: a reinstall restores those and deletes no other.
 *
 * @param {string} shipped  skill directory in the package
 * @param {string} deployed installed copy
 * @returns {boolean}
 */
function differs(shipped, deployed) {
  return fs.readdirSync(shipped, { withFileTypes: true }).some((entry) => {
    if (entry.name.startsWith(".")) return false;
    const from = path.join(shipped, entry.name);
    const to = path.join(deployed, entry.name);
    if (entry.isDirectory()) return differs(from, to);
    const installed = readText(to);
    return installed === null || withoutModel(installed) !== withoutModel(fs.readFileSync(from, "utf8"));
  });
}

/** @param {string} a @param {string} b @returns {boolean} whether both paths exist and are one directory */
function sameDir(a, b) {
  return fs.existsSync(a) && fs.existsSync(b) && fs.realpathSync(a) === fs.realpathSync(b);
}

/**
 * @param {Skill[]} personal
 * @param {string} root the project's `skills` directory
 * @param {string} personalRoot
 * @returns {{ skills: Skill[], broken: string[] }} what the project adds: a link to a personal skill is no copy
 */
function scanProject(personal, root, personalRoot) {
  if (sameDir(root, personalRoot)) return { skills: [], broken: [] };
  const reals = new Set(personal.map((skill) => skill.real));
  const { skills, broken } = scanSkills(root);
  return { skills: skills.filter((skill) => !reals.has(skill.real)), broken };
}

/** @param {string} homeClaude @param {string} cwd @returns {Finding[]} */
function duplicatedRules(homeClaude, cwd) {
  const holdsRules = (file) => readText(file)?.includes(HARNESS_RULES) === true;
  if (!holdsRules(path.join(homeClaude, "AGENTS.md")) || !holdsRules(path.join(cwd, "AGENTS.md"))) return [];
  return [{
    warning: "Las reglas del harness se cargan dos veces: desde ~/.claude/AGENTS.md y desde el AGENTS.md del proyecto",
    action: "Si el proyecto es solo tuyo, deja en su AGENTS.md solo las reglas propias; si lo usan otras personas o herramientas, déjalo como está",
  }];
}

/** @param {Skill[]} personal @param {Skill[]} project @returns {Finding[]} */
function duplicatedSkills(personal, project) {
  const names = new Set(personal.map((skill) => skill.name));
  const twice = project.filter((skill) => names.has(skill.name)).map((skill) => printable(skill.name));
  if (twice.length === 0) return [];
  return [{
    warning: `Skills duplicadas en ~/.claude/skills y .claude/skills: ${twice.join(", ")}`,
    action: "Borra la copia del proyecto, o la personal si el proyecto necesita la suya",
  }];
}

/** @param {Skill[]} skills @param {string} pkgRoot @param {string} flag install scope @returns {Finding[]} */
function outdatedSkills(skills, pkgRoot, flag) {
  const stale = skills.filter((skill) => {
    const shipped = path.join(pkgRoot, "skills", skill.name);
    return fs.existsSync(path.join(shipped, "SKILL.md")) && differs(shipped, skill.dir);
  });
  if (stale.length === 0) return [];
  const where = flag === "--global" ? "~/.claude/skills" : ".claude/skills";
  return [{
    warning: `En ${where} difiere del paquete: ${stale.map((skill) => printable(skill.name)).join(", ")}`,
    action: `Reinstala con \`npx lean-agent-harness ${flag} --auto\` y el --profile que usaste (sin él se instalan todas las skills); sobrescribe tus cambios en ellas`,
  }];
}

/** @param {unknown} matcher @returns {boolean} whether a SessionStart hook with it runs after /clear */
function coversClear(matcher) {
  if (matcher === undefined || matcher === "" || matcher === "*") return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test("clear");
  } catch {
    return false;
  }
}

/** @param {string} homeClaude @param {string} pkgRoot @returns {Finding[]} */
function memoryHook(homeClaude, pkgRoot) {
  const file = path.join(homeClaude, "settings.json");
  const text = readText(file);
  if (text === null) return [];
  let settings;
  try {
    settings = JSON.parse(text);
  } catch {
    // The parser's message quotes the file, so it is dropped.
    throw new Error(`${file} no es JSON válido`);
  }
  const shipped = JSON.parse(fs.readFileSync(path.join(pkgRoot, "guard", "claude", "memory-start.json"), "utf8"));
  const command = shipped.entry.hooks[0].command;
  const entries = settings?.hooks?.[shipped.event];
  const ours = (Array.isArray(entries) ? entries : []).filter(
    (entry) => Array.isArray(entry?.hooks) && entry.hooks.some((hook) => hook?.command === command),
  );
  if (ours.length === 0 || ours.some((entry) => coversClear(entry.matcher))) return [];
  return [{
    warning: "El hook de memoria no se ejecuta tras /clear",
    action: "Reinstala con `npx lean-agent-harness --global --auto --memory-hook` y el --profile que usaste; si cambiaste el matcher, añade `clear` en ~/.claude/settings.json",
  }];
}

/** @param {{ home: string, cwd: string, pkgRoot: string }} dirs */
function diagnose({ home, cwd, pkgRoot }) {
  const homeClaude = path.join(home, ".claude");
  const projectClaude = path.join(cwd, ".claude");
  const installed = fs.existsSync(homeClaude);
  const personalRoot = path.join(homeClaude, "skills");
  const personal = scanSkills(personalRoot);
  const project = scanProject(personal.skills, path.join(projectClaude, "skills"), personalRoot);

  const findings = [
    // Run from the home directory, the project folder is the global one.
    ...(sameDir(homeClaude, projectClaude) ? [] : duplicatedRules(homeClaude, cwd)),
    ...duplicatedSkills(personal.skills, project.skills),
    ...outdatedSkills(personal.skills, pkgRoot, "--global"),
    ...outdatedSkills(project.skills, pkgRoot, "--local"),
    ...memoryHook(homeClaude, pkgRoot),
    ...[...personal.broken, ...project.broken].map((link) => ({
      warning: `Skill con enlace roto: ${printable(link)}`,
      action: "Borra el enlace o restaura su destino",
    })),
  ];
  return { installed, findings, costs: standingCosts([...personal.skills, ...project.skills]) };
}

/**
 * @param {{ home: string, cwd: string, pkgRoot: string }} dirs user home, project directory, package root
 * @returns {number} exit code: 0 even with warnings, 1 only when something cannot be read
 */
function runDoctor(dirs) {
  let report;
  try {
    report = diagnose(dirs);
  } catch (err) {
    console.error(err.code ? `lah doctor: no se puede leer ${printable(String(err.path))} (${err.code})` : `lah doctor: ${err.message}`);
    return 1;
  }
  const { installed, findings, costs } = report;
  console.log("Diagnóstico de lah (solo lectura)");
  if (!installed) console.log("  sin instalación global (~/.claude no existe)");
  for (const { warning, action } of findings) console.log(`  ! ${warning}\n    → ${action}`);
  const total = costs.reduce((sum, cost) => sum + cost.bytes, 0);
  console.log(`Descripciones siempre en contexto: ${total} bytes en ${costs.length} skills`);
  for (const { name, bytes } of costs.slice(0, LARGEST)) console.log(`  ${String(bytes).padStart(6)}  ${printable(name)}`);
  console.log(findings.length === 0 ? "Sin avisos." : `Avisos: ${findings.length}`);
  return 0;
}

module.exports = { runDoctor };
