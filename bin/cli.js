#!/usr/bin/env node
"use strict";

/**
 * Lean Agent Harness — deployment CLI (npx).
 *
 * Manifest-driven installer: every supported environment is declared once in a
 * declarative table and deployed by a single engine. No per-platform copy-paste.
 *
 * Modes:
 *   (default) deploy into the current project
 *   --global  deploy into the user home (~/.claude, ~/.pi, ~/.config/opencode, ...)
 *
 * Flags: --help | -h | --version | -v | --global | -g | --local | -l | --all | --auto | --guard (with --global)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const { version } = require("../package.json");
const { mergeHook } = require("../guard/claude/merge-settings.js");
const { mergePermission } = require("../guard/opencode/merge-permission.js");
const { runModels, applyModels } = require("./models.js");
const { runDoctor } = require("./doctor.js");

const PKG_ROOT = path.resolve(__dirname, "..");

/**
 * @typedef {Object} Entry
 * @property {"file"|"dir"|"settings-hook"|"opencode-permission"} kind
 *           file = instruction file (.bak on divergence); dir = mirrored directory;
 *           settings-hook = merge a hook into a Claude Code settings.json;
 *           opencode-permission = merge permission rules into an OpenCode opencode.json
 * @property {string} src         Path relative to the package root
 * @property {string} dest        Path relative to the target base
 * @property {string} mode        "" | "if-missing" (file kind: never overwrite an existing dest)
 *           | "merge" (file kind: back up a divergent dest and merge its rules into the
 *           deployed file as a "Project Rules" section)
 *
 * @typedef {Object} Target
 * @property {string} id          `target` column of manifest.tsv
 * @property {string} name        Human-readable label
 * @property {string} base        Destination base directory (project root or home)
 * @property {Entry[]} entries
 */

const LABELS = {
  core: "Core",
  claude: "Claude Code",
  agents: "Agent Skills (.agents: Pi · OpenCode · Codex · Copilot · Cursor)",
  pi: "Pi",
  opencode: "OpenCode",
  codex: "Codex",
  copilot: "Copilot",
  commandcode: "CommandCode",
  "pi-guard": "Pi guard",
  "claude-guard": "Claude Code guard",
  "opencode-guard": "OpenCode guard",
  "codex-guard": "Codex guard",
  "claude-memory": "Claude Code memory hooks",
};

/**
 * Parse manifest.tsv.
 * @param {string} text
 * @returns {{scope: string, target: string, entry: Entry}[]}
 */
function parseManifest(text) {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .map((line, index) => ({ line, lineNumber: index + 1 }))
    .filter(({ line }) => line.trim() !== "" && !line.startsWith("#"))
    .map(({ line, lineNumber }) => {
      const columns = line.split("\t");
      if (columns.length !== 5 && columns.length !== 6) {
        throw new Error(`manifest.tsv line ${lineNumber}: expected 5 or 6 columns, got ${columns.length}`);
      }
      const [scope, target, kind, src, dest, mode = ""] = columns;
      return {
        scope,
        target,
        entry: {
          kind,
          src,
          dest,
          mode: mode.trim(),
        },
      };
    });
}

/**
 * @param {string} scope
 * @param {string} base
 * @returns {Target[]}
 */
function targetsFor(scope, base) {
  const rows = parseManifest(fs.readFileSync(path.join(PKG_ROOT, "manifest.tsv"), "utf8"));
  /** @type {Map<string, Target>} */
  const byId = new Map();
  for (const row of rows.filter((r) => r.scope === scope)) {
    if (!byId.has(row.target)) {
      byId.set(row.target, { id: row.target, name: LABELS[row.target] || row.target, base, entries: [] });
    }
    byId.get(row.target).entries.push(row.entry);
  }
  return [...byId.values()];
}

/** Declarative deployment manifest, resolved against the current environment. */
const TARGETS = {
  local: () => targetsFor("local", process.env.LAH_FAKE_CWD || process.cwd()),
  global: (home) => targetsFor("global", home),
  "global-guard": (home) => targetsFor("global-guard", home),
  "global-memory": (home) => targetsFor("global-memory", home),
};

const c = process.stdout.isTTY
  ? { reset: "\x1b[0m", bold: "\x1b[1m", green: "\x1b[32m", cyan: "\x1b[36m", dim: "\x1b[2m" }
  : { reset: "", bold: "", green: "", cyan: "", dim: "" };

const PROFILES = ["core", "daily-core", "full"];

/**
 * Skill folders a profile omits: "core" skips every one of profile-extras.txt, "daily-core" the same
 * ones except memory, "full" none.
 * @param {string} profile
 * @returns {Set<string>}
 */
function excludedSkills(profile) {
  if (profile === "full") return new Set();
  const text = fs.readFileSync(path.join(PKG_ROOT, "profile-extras.txt"), "utf8");
  const extras = new Set(
    text
      .replace(/\r/g, "")
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("#")),
  );
  if (profile === "daily-core") extras.delete("memory");
  return extras;
}

/**
 * A profile filters what is copied but removes nothing, so report the skipped skills an earlier
 * install left behind: they still cost standing tokens.
 *
 * @param {string} dest    Deployed skills directory
 * @param {Set<string>} exclude
 */
function reportLeftovers(dest, exclude) {
  const left = [...exclude].filter((name) => fs.existsSync(path.join(dest, name, "SKILL.md")));
  if (left.length === 0) return;
  console.log(`  ! ${dest}: quedan skills fuera del perfil (${left.join(", ")}); siguen gastando contexto. Bórralas a mano si no las usas.`);
}

/**
 * @param {string} src
 * @param {string} dest
 * @param {Set<string>} [exclude] top-level entries of src to skip (dotfiles and dot directories are skipped at every depth)
 */
function copyDir(src, dest, exclude = new Set()) {
  fs.cpSync(src, dest, {
    recursive: true,
    force: true,
    filter: (from) => {
      if (from === src) return true;
      const name = path.basename(from);
      return !name.startsWith(".") && !(path.dirname(from) === src && exclude.has(name));
    },
  });
}

/**
 * First free backup name: "<name>.bak", then "<name>.bak.1", "<name>.bak.2", ...
 * Existing backups are never overwritten.
 *
 * @param {string} destPath
 * @returns {string}
 */
function backupPath(destPath) {
  let candidate = `${destPath}.bak`;
  for (let n = 1; fs.existsSync(candidate); n++) candidate = `${destPath}.bak.${n}`;
  return candidate;
}

/** Merge mode: markers delimiting the user's rules inside a deployed instruction file. */
const MERGE_START = "<!-- lah:project-rules:start -->";
const MERGE_END = "<!-- lah:project-rules:end -->";
const MERGE_HEADING = "## Project Rules\n\n";
/** Strings identifying a file the harness itself deployed (any version): replaced bare, never absorbed. */
const HARNESS_MARKS = [
  "lean-agent-harness",
  "Single source of truth for all coding agents",
  "# Claude Code Project Configuration",
];

/**
 * The user's section inside a managed instruction file (between the markers, trimmed),
 * or null when the file carries no markers.
 * @param {string} text
 * @returns {string | null}
 */
function sectionOf(text) {
  const at = text.indexOf(MERGE_START);
  if (at === -1) return null;
  let body = text.slice(at + MERGE_START.length);
  const end = body.indexOf(MERGE_END);
  if (end !== -1) body = body.slice(0, end);
  return body.trim();
}

/**
 * Write an instruction file. A destination that differs from the package payload is
 * preserved as "<name>.bak" (or the next free "<name>.bak.N") first. With mode
 * "if-missing" an existing destination is left untouched (seed files). With mode
 * "merge" the divergent destination's rules also survive in context: a user file is
 * merged as a "Project Rules" section, a managed file keeps its section across
 * payload upgrades, and a file the harness itself deployed is replaced bare.
 * Writing a byte-identical result is a no-op, so reinstalling is stable.
 *
 * @param {string} srcPath
 * @param {string} destPath
 * @param {string} [mode]
 */
function writeInstruction(srcPath, destPath, mode = "") {
  if (mode === "if-missing" && fs.existsSync(destPath)) return;
  const payload = fs.readFileSync(srcPath, "utf8");
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  let current = null;
  try {
    current = fs.readFileSync(destPath, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") {
      throw err;
    }
  }
  if (current === null) {
    fs.copyFileSync(srcPath, destPath);
    return;
  }
  if (current === payload) return;
  let next = null;
  if (mode === "merge") {
    const marked = sectionOf(current);
    const userRules = marked === null && !HARNESS_MARKS.some((m) => current.includes(m)) ? current.trim() : "";
    const body = marked ?? (userRules ? MERGE_HEADING + userRules : "");
    next = body ? `${payload.replace(/\s+$/, "")}\n\n${MERGE_START}\n${body}\n${MERGE_END}\n` : payload;
  }
  if (next !== null && next === current) return;
  fs.copyFileSync(destPath, backupPath(destPath));
  if (next !== null) fs.writeFileSync(destPath, next);
  else fs.copyFileSync(srcPath, destPath);
}

/**
 * True when a directory above the last component of rel is a symlink. Stops at the first component
 * that is missing or not a directory: nothing below it can be followed.
 *
 * @param {string} dest Deployed directory (itself may be a symlink)
 * @param {string} rel  Path relative to dest
 * @returns {boolean}
 */
function goesThroughLink(dest, rel) {
  let current = dest;
  for (const part of rel.split("/").slice(0, -1)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat || !stat.isDirectory()) return stat?.isSymbolicLink() === true;
  }
  return false;
}

/**
 * Delete the deployed copies of skills and commands removed from the package (retired.tsv).
 * An entry applies to the manifest row whose src prefixes it. The copy is deleted only when it
 * carries the marker line it shipped with, so a skill of the user's own with the same name
 * survives, and never when the package ships that path again. A row must be exactly
 * "path<TAB>marker" and the path must have no empty, "." or ".." segment; anything else is skipped,
 * as is a path that goes through a symlinked directory.
 *
 * @param {string} src  Manifest src of the directory row
 * @param {string} dest Deployed directory
 */
function retireStale(src, dest) {
  const list = path.join(PKG_ROOT, "retired.tsv");
  if (!fs.existsSync(list)) return;
  const text = fs.readFileSync(list, "utf8");
  for (const line of text.replace(/\r/g, "").split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    const [entry, marker, ...extra] = line.split("\t");
    if (!entry.startsWith(`${src}/`)) continue;
    const rel = entry.slice(src.length + 1);
    if (!marker || extra.length > 0 || rel.split("/").some((part) => ["", ".", ".."].includes(part))) {
      console.error(`retired.tsv: ignoring malformed row ${JSON.stringify(line)}`);
      continue;
    }
    if (fs.existsSync(path.join(PKG_ROOT, entry))) continue;
    if (goesThroughLink(dest, rel)) continue;
    const target = path.join(dest, rel);
    const stat = fs.statSync(target, { throwIfNoEntry: false });
    if (!stat) continue;
    const probe = stat.isDirectory() ? path.join(target, "SKILL.md") : target;
    const lines = fs.existsSync(probe) ? fs.readFileSync(probe, "utf8").replace(/\r/g, "").split("\n") : [];
    if (!lines.includes(marker)) continue;
    fs.rmSync(target, { recursive: true });
    console.log(`  retired ${path.relative(dest, target)}`);
  }
}

/**
 * @param {Target} t
 * @param {Set<string>} [exclude] skill folders to skip (profile)
 * @returns {boolean} success
 */
function deployTarget(t, exclude = new Set()) {
  try {
    for (const { kind, src, dest, mode } of t.entries) {
      const from = path.join(PKG_ROOT, src);
      const to = path.join(t.base, dest);
      if (kind === "file") writeInstruction(from, to, mode);
      else if (kind === "settings-hook") mergeHook(from, to);
      else if (kind === "opencode-permission") mergePermission(from, to);
      else {
        const skipped = src === "skills" ? exclude : new Set();
        copyDir(from, to, skipped);
        retireStale(src, to);
        reportLeftovers(to, skipped);
      }
    }
    const label = t.base.replace(process.env.LAH_FAKE_HOME || os.homedir(), "~");
    console.log(`  ${c.green}✔${c.reset} ${label} (${t.name})`);
    return true;
  } catch (err) {
    console.error(`  ${c.bold}\x1b[31m✖${c.reset} ${t.name}: ${err.message}`);
    return false;
  }
}

/**
 * @param {Target[]} targets
 * @param {string} profile
 * @returns {{ok: number, failed: number}}
 */
function deployAll(targets, profile) {
  const exclude = excludedSkills(profile);
  let ok = 0;
  let failed = 0;
  for (const t of targets) (deployTarget(t, exclude) ? ok++ : failed++);
  return { ok, failed };
}

/** Folders whose presence selects a target for --auto. `shared` ones also select the cross-tool "agents" target. */
const MARKERS = {
  global: {
    ".claude": ["claude"],
    ".commandcode": ["commandcode"],
    ".pi": ["pi", "agents"],
    ".codex": ["codex", "agents"],
    ".copilot": ["copilot", "agents"],
    ".config/opencode": ["opencode", "agents"],
    ".agents": ["agents"],
  },
  local: {
    ".claude": ["claude"],
    ".commandcode": ["commandcode"],
    ".opencode": ["opencode", "agents"],
    ".pi": ["agents"],
    ".codex": ["agents"],
    ".github": ["agents"],
    ".cursor": ["agents"],
    ".agents": ["agents"],
  },
};

/**
 * True when the marker is a folder. One that cannot be inspected (a symlink loop, no permission) counts
 * as present, so that deploying to it reports the error instead of skipping the tool in silence.
 *
 * @param {string} dir
 * @returns {boolean}
 */
function hasMarker(dir) {
  try {
    return fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return true;
  }
}

/**
 * With --auto, keep the targets whose folders exist under base; with none detected, keep all.
 * The root instruction files (target "core") are always kept.
 *
 * @param {"global"|"local"} scope
 * @param {Target[]} targets every target of the scope
 * @param {boolean} auto
 * @returns {Target[]}
 */
function selectTargets(scope, targets, auto) {
  if (!auto) return targets;
  const found = new Set(
    Object.entries(MARKERS[scope]).flatMap(([dir, ids]) =>
      hasMarker(path.join(targets[0].base, dir)) ? ids : [],
    ),
  );
  if (found.size === 0) return targets;
  return targets.filter((t) => t.id === "core" || found.has(t.id));
}

function deployLocal(profile = "full", auto = false) {
  console.log(`\nModo: ${c.bold}Local${c.reset} (${c.dim}${process.env.LAH_FAKE_CWD || process.cwd()}${c.reset})`);
  return deployAll(selectTargets("local", TARGETS.local(), auto), profile);
}

function deployGlobal(profile = "full", guard = false, memoryHook = false, auto = false) {
  const home = process.env.LAH_FAKE_HOME || os.homedir();
  console.log(`\nModo: ${c.bold}Global${c.reset} (${c.dim}${home}${c.reset})`);
  const all = TARGETS.global(home);
  const selected = selectTargets("global", all, auto);
  // The memory hooks call the skill that the claude target deploys.
  if (memoryHook && !selected.some((t) => t.id === "claude")) selected.push(...all.filter((t) => t.id === "claude"));
  const result = deployAll(
    [...selected, ...(guard ? TARGETS["global-guard"](home) : []), ...(memoryHook ? TARGETS["global-memory"](home) : [])],
    profile,
  );
  if (!applyModels(home)) result.failed++;
  return result;
}

const HELP = `Lean Agent Harness v${version}
Despliegue multi-plataforma de reglas, comandos y skills para agentes de código.

Uso:
  npx lean-agent-harness            Instalar en el proyecto actual (local)
  npx lean-agent-harness --global   Instalar en el home del usuario (~/.claude, ...)
  lean | lah                        Alias si se instaló globalmente
  lah models                        Ver o fijar el modelo de cada fase (lah models set <fase> <modelo>)
  lah doctor                        Diagnosticar lo que carga cada sesión de Claude Code (solo lectura)

Flags:
  -l, --local     Desplegar en el proyecto actual (comportamiento por defecto)
  -g, --global    Desplegar en carpetas de usuario (~/)
  --all           Todos los entornos soportados (comportamiento por defecto)
  --auto          Solo los entornos cuyas carpetas existen; si no hay ninguna, todos
  --profile <p>   core = sin skills extra (ver profile-extras.txt) | daily-core = core más memory
                  | full (por defecto). Un perfil no borra skills ya instaladas
  --guard         Con --global: instala el guard (hook de Claude Code, permisos de OpenCode, extensión de Pi y reglas de Codex) que bloquea
                  secretos y comandos destructivos. Ejecuta código en el agente: es opt-in
  --memory-hook   Con --global: instala los hooks de Claude Code que leen la memoria al iniciar y piden guardar un
                  session-summary al terminar. Ejecuta código en el agente: es opt-in; no admite --profile core
  -h, --help      Mostrar esta ayuda
  -v, --version   Mostrar versión

Entornos: Claude Code · Pi · CommandCode · OpenCode · Cursor · Codex · Copilot (destinos en manifest.tsv)
`;

/** @returns {number} exit code */
function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  if (argv.includes("--version") || argv.includes("-v")) {
    console.log(version);
    return 0;
  }

  if (argv[0] === "models") return runModels(argv.slice(1), process.env.LAH_FAKE_HOME || os.homedir());
  if (argv[0] === "doctor") {
    if (argv.length > 1) {
      console.error("doctor no admite argumentos. Usa: lah doctor");
      return 1;
    }
    const home = process.env.LAH_FAKE_HOME || os.homedir();
    return runDoctor({ home, cwd: process.env.LAH_FAKE_CWD || process.cwd(), pkgRoot: PKG_ROOT });
  }

  let profile = "full";
  const rest = [...argv];
  const at = rest.indexOf("--profile");
  if (at !== -1) {
    profile = rest[at + 1] ?? "";
    rest.splice(at, 2);
    if (!PROFILES.includes(profile)) {
      console.error(`Perfil desconocido: "${profile}". Usa: ${PROFILES.join(" | ")}`);
      return 1;
    }
  }

  const validFlags = new Set(["--global", "-g", "--local", "-l", "--all", "--auto", "--guard", "--memory-hook"]);
  const unknownArgs = rest.filter((a) => !validFlags.has(a));

  if (unknownArgs.length > 0) {
    console.error(`Flag desconocido: ${unknownArgs.join(" ")}\n\n${HELP}`);
    return 1;
  }

  const auto = argv.includes("--auto");
  if (auto && argv.includes("--all")) {
    console.error("--all y --auto son incompatibles: usa solo uno.");
    return 1;
  }
  const isGlobal = argv.includes("--global") || argv.includes("-g");
  const guard = argv.includes("--guard");
  if (guard && !isGlobal) {
    console.error("--guard requiere --global: las extensiones de proyecto solo cargan si el proyecto es de confianza.");
    return 1;
  }
  const memoryHook = argv.includes("--memory-hook");
  if (memoryHook && !isGlobal) {
    console.error("--memory-hook requiere --global: los hooks se registran en ~/.claude/settings.json.");
    return 1;
  }
  if (memoryHook && profile === "core") {
    console.error("--memory-hook no admite --profile core: ese perfil omite la skill memory que los hooks usan.");
    return 1;
  }
  const { failed } = isGlobal ? deployGlobal(profile, guard, memoryHook, auto) : deployLocal(profile, auto);

  if (failed > 0) return 1;
  console.log(`\n${c.green}${c.bold}Done!${c.reset} Arnés desplegado correctamente.\n`);
  return 0;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = {
  TARGETS,
  parseManifest,
  deployTarget,
  deployLocal,
  deployGlobal,
  writeInstruction,
  PKG_ROOT,
  version,
};