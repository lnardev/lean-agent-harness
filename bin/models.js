"use strict";

/**
 * Stage Models: the model each workflow stage runs with, per tool. The choice is stored in
 * ~/.config/lah/models.json and written as the `model:` frontmatter line of the deployed copy.
 * A stage with no entry has no line, so the tool keeps the session model.
 */

const fs = require("fs");
const path = require("path");

const STAGES = ["plan-flow", "orchestrate", "review-audit", "commit", "pull-request"];

/** Deployed file that carries the model of a stage, relative to the user's home. */
const FILES = {
  claude: (stage) => path.join(".claude", "skills", stage, "SKILL.md"),
  opencode: (stage) => path.join(".config", "opencode", "commands", `${stage}.md`),
  commandcode: (stage) => path.join(".commandcode", "skills", stage, "SKILL.md"),
};
const TOOLS = Object.keys(FILES);
const WITHOUT_SKILL_MODEL = ["codex", "pi"];

/** A model alias, id or provider path: nothing that could add a second YAML key or line. */
const MODEL = /^[A-Za-z0-9](?:[A-Za-z0-9._:/#@[\]-]{0,126}[A-Za-z0-9._/#@\]-])?$/;
const FRONTMATTER = /^(---\r?\n)([\s\S]*?\r?\n)(---(?:\r?\n|$))/;

const USAGE = `Uso:
  lah models                                     Ver el modelo de cada fase
  lah models set <fase> <modelo> [--tool <t>]    Fijar el modelo de una fase
  lah models unset <fase> [--tool <t>]           Volver al modelo de la sesión

Fases: ${STAGES.join(", ")}
Herramientas: ${TOOLS.join(", ")} (por defecto claude)`;

/** @typedef {Record<string, Record<string, string>>} Config tool → stage → model */

/** @param {unknown} value */
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} file
 * @returns {Config} empty when the file does not exist
 * @throws when the file is not a tool → stage → model object
 */
function readConfig(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw err;
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file} no es JSON válido: ${err.message}`);
  }
  const valid =
    isObject(config) &&
    Object.values(config).every((stages) => isObject(stages) && Object.values(stages).every((m) => typeof m === "string" && MODEL.test(m)));
  if (!valid) throw new Error(`${file} debe tener la forma {"herramienta": {"fase": "modelo"}}`);
  return config;
}

/**
 * Set or remove the `model:` line of a deployed file, leaving every other byte as it was.
 * A file that is, or sits in, a symlinked skill is not written: the change would land outside the install.
 *
 * @param {string} home
 * @param {string} tool
 * @param {string} stage
 * @param {string | null} model null removes the line
 * @returns {"written" | "missing"} missing when nothing was deployed there or it could not be written
 */
function writeModel(home, tool, stage, model) {
  const file = path.join(home, FILES[tool](stage));
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return "missing";
  const linkedSkill = path.basename(file) === "SKILL.md" && fs.lstatSync(path.dirname(file)).isSymbolicLink();
  if (stat.isSymbolicLink() || linkedSkill) {
    console.error(`  ! ${file} es un enlace simbólico: no se modifica`);
    return "missing";
  }
  const text = fs.readFileSync(file, "utf8");
  const match = FRONTMATTER.exec(text);
  if (!match) {
    console.error(`  ! ${file} no tiene frontmatter: no se modifica`);
    return "missing";
  }
  const [whole, open, body, close] = match;
  const eol = open.endsWith("\r\n") ? "\r\n" : "\n";
  const line = model === null ? "" : `model: ${model}${eol}`;
  const next = `${open}${body.replace(/^model:.*\r?\n/gm, "")}${line}${close}${text.slice(whole.length)}`;
  if (next !== text) fs.writeFileSync(file, next);
  return "written";
}

/** @param {string} home */
function configPath(home) {
  return path.join(home, ".config", "lah", "models.json");
}

/**
 * Write the configured models into the deployed copies. Run after every global install, because the
 * install overwrites each copy with the package's, which carries no model line. A stage that is not
 * deployed is skipped; a corrupt config is reported and nothing is written.
 *
 * @param {string} home
 * @returns {boolean} false when models.json could not be read
 */
function applyModels(home) {
  try {
    const config = readConfig(configPath(home));
    let applied = 0;
    for (const tool of TOOLS) {
      for (const stage of STAGES) {
        const model = config[tool]?.[stage];
        if (model !== undefined && writeModel(home, tool, stage, model) === "written") applied++;
      }
    }
    if (applied > 0) console.log(`  ✔ modelos por fase: ${applied}`);
    return true;
  } catch (err) {
    console.error(err.message);
    return false;
  }
}

/** @param {Config} config */
function list(config) {
  for (const tool of TOOLS) {
    for (const stage of STAGES) {
      console.log(`  ${tool.padEnd(13)}${stage.padEnd(14)}${config[tool]?.[stage] ?? "modelo de la sesión"}`);
    }
  }
}

/** @param {string} message @returns {number} exit code */
function fail(message) {
  console.error(message);
  return 1;
}

/**
 * @param {string[]} argv arguments after `models`
 * @param {string} home
 * @returns {number} exit code
 */
function runModels(argv, home) {
  const args = [...argv];
  let tool = "claude";
  const at = args.indexOf("--tool");
  if (at !== -1) {
    tool = args[at + 1] ?? "";
    args.splice(at, 2);
  }
  const [action = "list", stage, model, ...extra] = args;
  const file = configPath(home);

  try {
    if (action === "list" && args.length <= 1) {
      list(readConfig(file));
      return 0;
    }
    const expected = action === "set" ? 3 : action === "unset" ? 2 : 0;
    if (args.length !== expected || extra.length > 0) return fail(USAGE);
    if (WITHOUT_SKILL_MODEL.includes(tool)) return fail(`${tool} no admite modelo por skill: usa el modelo de la sesión.`);
    if (!TOOLS.includes(tool)) return fail(`Herramienta desconocida: "${tool}". Usa: ${TOOLS.join(", ")}`);
    if (!STAGES.includes(stage)) return fail(`Fase desconocida: "${stage}". Usa: ${STAGES.join(", ")}`);
    if (action === "set" && !MODEL.test(model)) return fail(`Modelo no válido: ${JSON.stringify(model)}`);

    const config = readConfig(file);
    const stages = { ...config[tool] };
    if (action === "set") stages[stage] = model;
    else delete stages[stage];
    if (Object.keys(stages).length > 0) config[tool] = stages;
    else delete config[tool];

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
    const applied = writeModel(home, tool, stage, action === "set" ? model : null);
    const state = action === "set" ? model : "modelo de la sesión";
    const pending = action === "set" && applied === "missing" ? " (se aplicará al instalar)" : "";
    console.log(`  ${tool} ${stage}: ${state}${pending}`);
    return 0;
  } catch (err) {
    return fail(err.message);
  }
}

if (require.main === module) {
  const [action, home] = process.argv.slice(2);
  process.exit(action === "apply" && home && applyModels(home) ? 0 : 1);
}

module.exports = { runModels, applyModels };
