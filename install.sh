#!/usr/bin/env bash
# Lean Agent Harness — cross-platform installer (curl | bash)
# Modes: local (project) | global (user home). Detection + flags, never hangs without a TTY.
set -euo pipefail

REPO="${GITHUB_REPO:-lnardev/lean-agent-harness}"
BRANCH="${GITHUB_BRANCH:-main}"
# LAH_VERSION pins a release tag (X.Y.Z) instead of the branch; LAH_SHA256 verifies the downloaded archive;
# LAH_ARCHIVE_URL overrides the download URL entirely (mirrors, tests).

GREEN='\033[32m'; CYAN='\033[36m'; YELLOW='\033[33m'; BOLD='\033[1m'; DIM='\033[2m'; NC='\033[0m'

TARGET_MODE=""
STRATEGY=""
PROFILE="full"
GUARD=false
MEMORY_HOOK=false
while [ $# -gt 0 ]; do
  case "$1" in
    --global|-g) TARGET_MODE="global" ;;
    --local|-l)  TARGET_MODE="local" ;;
    --all)       STRATEGY="all" ;;
    --auto)      STRATEGY="auto" ;;
    --guard)     GUARD=true ;;
    --memory-hook) MEMORY_HOOK=true ;;
    --profile)
      PROFILE="${2:-}"
      case "$PROFILE" in
        core|full) shift ;;
        *) echo "Perfil desconocido: \"$PROFILE\". Usa: core | full" >&2; exit 64 ;;
      esac
      ;;
    *) echo "Flag desconocido: $1 (solo: --global, --local, --all, --auto, --guard, --memory-hook, --profile core|full)" >&2; exit 64 ;;
  esac
  shift
done

if [ "$GUARD" = true ] && [ "$TARGET_MODE" != "global" ]; then
  echo "--guard requiere --global: las extensiones de proyecto solo cargan si el proyecto es de confianza." >&2
  exit 64
fi

if [ "$MEMORY_HOOK" = true ] && [ "$TARGET_MODE" != "global" ]; then
  echo "--memory-hook requiere --global: los hooks se registran en ~/.claude/settings.json." >&2
  exit 64
fi

if [ "$MEMORY_HOOK" = true ] && [ "$PROFILE" = "core" ]; then
  echo "--memory-hook no admite --profile core: ese perfil omite la skill memory que los hooks usan." >&2
  exit 64
fi

if ! command -v node >/dev/null 2>&1; then
  if [ "$GUARD" = true ]; then
    echo "--guard necesita node para registrar el hook de Claude Code y los permisos de OpenCode (y para que el hook funcione)." >&2
    exit 1
  fi
  if [ "$MEMORY_HOOK" = true ]; then
    echo "--memory-hook necesita node para registrar los hooks de Claude Code y para que funcionen." >&2
    exit 1
  fi
fi

TTY_DEV=""
if [ -c /dev/tty ]; then TTY_DEV="/dev/tty"; fi

ask() {
  local response=""
  if [ -n "$TTY_DEV" ]; then
    printf "%b" "$1" > "/dev/tty"
    read -r response < "/dev/tty" || true
  fi
  printf "%s" "${response:-$2}"
}

echo -e "\n${BOLD}${CYAN}Lean Agent Harness${NC} — Instalador Universal\n"

# 1. Mode: global vs local
if [ -z "$TARGET_MODE" ]; then
  if [ -n "$TTY_DEV" ]; then
    echo -e "${BOLD}¿Dónde deseas instalar el arnés?${NC}"
    echo -e "  ${CYAN}[1]${NC} Global (~/ en carpetas de usuario)"
    echo -e "  ${CYAN}[2]${NC} Local (en el proyecto actual: $(pwd))"
    mode_choice="$(ask "Selecciona [1/2] (por defecto 1): " "1")"
    [ "$mode_choice" = "2" ] && TARGET_MODE="local" || TARGET_MODE="global"
    echo ""
  else
    TARGET_MODE="global"
  fi
fi

if [ "$TARGET_MODE" = "global" ]; then
  BASE_DIR="${HOME}"
  echo -e "Modo: ${BOLD}Global${NC} (${DIM}${BASE_DIR}${NC})\n"
else
  BASE_DIR="$PWD"
  echo -e "Modo: ${BOLD}Local${NC} (${DIM}${BASE_DIR}${NC})\n"
fi

# 2. Source: local override for testing, otherwise the GitHub tarball
if [ -n "${LAH_SOURCE:-}" ] && [ -d "$LAH_SOURCE" ]; then
  SRC="$LAH_SOURCE"
  echo -e "${DIM}Fuente: $SRC (override local)${NC}"
else
  SRC="$(mktemp -d)"
  ARCHIVE="$(mktemp)"
  trap 'rm -rf "$SRC" "$ARCHIVE"' EXIT

  if [ -n "${LAH_VERSION:-}" ]; then
    if ! [[ "$LAH_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      echo "LAH_VERSION inválida: \"$LAH_VERSION\" (usa X.Y.Z)" >&2
      exit 64
    fi
    ARCHIVE_URL="https://github.com/${REPO}/archive/refs/tags/v${LAH_VERSION}.tar.gz"
  else
    ARCHIVE_URL="https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"
  fi
  ARCHIVE_URL="${LAH_ARCHIVE_URL:-$ARCHIVE_URL}"

  echo -e "${DIM}Descargando arnés desde ${ARCHIVE_URL}...${NC}"
  curl -fsSL "$ARCHIVE_URL" -o "$ARCHIVE"

  if [ -n "${LAH_SHA256:-}" ]; then
    if command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum "$ARCHIVE" | cut -d' ' -f1)"
    else actual="$(shasum -a 256 "$ARCHIVE" | cut -d' ' -f1)"; fi
    expected="$(printf '%s' "$LAH_SHA256" | tr 'A-F' 'a-f')"
    if [ "$actual" != "$expected" ]; then
      echo -e "Checksum SHA-256 no coincide: se esperaba ${expected} y se obtuvo ${actual}. No se instaló nada." >&2
      exit 1
    fi
    echo -e "${DIM}Checksum SHA-256 verificado.${NC}"
  else
    echo -e "${YELLOW}LAH_SHA256 no definido: el arnés se instala sin verificar el checksum.${NC}"
  fi

  tar -xzf "$ARCHIVE" -C "$SRC" --strip-components=1
fi

# 3. Environment detection (ids match the `target` column of manifest.tsv)
detect() {
  local shared=false
  [ -d "$BASE_DIR/.claude" ] && echo "claude"
  [ -d "$BASE_DIR/.commandcode" ] && echo "commandcode"
  if [ "$TARGET_MODE" = "global" ]; then
    [ -d "$BASE_DIR/.pi" ] && { echo "pi"; shared=true; }
    [ -d "$BASE_DIR/.codex" ] && { echo "codex"; shared=true; }
    [ -d "$BASE_DIR/.copilot" ] && { echo "copilot"; shared=true; }
    [ -d "$BASE_DIR/.config/opencode" ] && { echo "opencode"; shared=true; }
  else
    [ -d "$BASE_DIR/.opencode" ] && { echo "opencode"; shared=true; }
    for d in .pi .codex .github .cursor; do [ -d "$BASE_DIR/$d" ] && shared=true; done
  fi
  [ -d "$BASE_DIR/.agents" ] && shared=true
  [ "$shared" = true ] && echo "agents"
  return 0
}
# String-based, not an array: stock macOS ships bash 3.2 (no mapfile).
DETECTED="$(detect | tr '\n' ' ')"
DETECTED="${DETECTED% }"

# Space-separated target ids to deploy. "core" (root instruction files) is local-only in the manifest.
if [ "$TARGET_MODE" = "global" ]; then
  ALL_TARGETS="claude agents pi opencode codex copilot commandcode"
else
  ALL_TARGETS="claude agents opencode commandcode"
fi
SELECTED=""

# 3.5 Strategy fallback: non-TTY runs without an explicit strategy must not be a silent no-op
if [ -z "$STRATEGY" ] && [ -z "$TTY_DEV" ]; then
  [ -n "$DETECTED" ] && STRATEGY="auto" || STRATEGY="all"
fi

if [ -z "$STRATEGY" ]; then
  if [ -n "$DETECTED" ]; then
    echo -e "${BOLD}Se detectaron configuraciones para: ${GREEN}$(echo $DETECTED)${NC}\n"
    echo -e "  ${CYAN}[1]${NC} Instalar únicamente en los detectados"
    echo -e "  ${CYAN}[2]${NC} Seleccionar manualmente uno por uno"
    echo -e "  ${CYAN}[3]${NC} Instalar en todos los soportados"
    choice="$(ask "Elige una opción [1/2/3] (por defecto 1): " "1")"
    case "$choice" in
      1) STRATEGY="auto" ;;
      2) STRATEGY="manual" ;;
      *) STRATEGY="all" ;;
    esac
  else
    echo -e "  ${YELLOW}No se detectaron carpetas de asistentes previas.${NC}\n"
    echo -e "  ${CYAN}[1]${NC} Instalar en todos los soportados"
    echo -e "  ${CYAN}[2]${NC} Seleccionar manualmente uno por uno"
    choice="$(ask "Elige una opción [1/2] (por defecto 1): " "1")"
    case "$choice" in 2) STRATEGY="manual" ;; *) STRATEGY="all" ;; esac
  fi
fi

case "$STRATEGY" in
  all)
    SELECTED="$ALL_TARGETS"
    echo -e "${DIM}Estrategia: todos los entornos soportados.${NC}\n"
    ;;
  auto)
    SELECTED="$DETECTED"
    [ -n "$SELECTED" ] || SELECTED="claude"   # nothing detected: Claude Code is the sensible baseline
    echo -e "${DIM}Estrategia: detectados ($(echo ${DETECTED:-ninguno})).${NC}\n"
    ;;
  manual)
    echo -e "${BOLD}Responde 's' (sí) o 'n' (no) para cada entorno:${NC}"
    for id in $ALL_TARGETS; do
      [[ "$(ask "  ¿Instalar en ${id}? [S/n]: " "s")" =~ ^[Ss] ]] && SELECTED="$SELECTED $id"
    done
    echo ""
    ;;
esac

# The guard is opt-in and independent of environment detection: --guard always deploys every guard target.
if [ "$GUARD" = true ]; then SELECTED="$SELECTED pi-guard codex-guard claude-guard opencode-guard"; fi
# The hooks call the memory skill that the claude target deploys, so --memory-hook selects both.
if [ "$MEMORY_HOOK" = true ]; then SELECTED="$SELECTED claude claude-memory"; fi

# 4. Deployment helpers (semantics mirror bin/cli.js: manifest.tsv is the SSOT)
MANIFEST="$SRC/manifest.tsv"
[ -f "$MANIFEST" ] || { echo "manifest.tsv no encontrado en $SRC" >&2; exit 1; }

# First free backup name: "<name>.bak", then "<name>.bak.1", ... Existing backups are never overwritten.
backup_path() {
  local candidate="$1.bak" n=1
  while [ -e "$candidate" ]; do candidate="$1.bak.$n"; n=$((n+1)); done
  printf '%s' "$candidate"
}

# Merge mode: markers delimiting the user's rules inside a deployed instruction file,
# and the strings identifying a file the harness itself deployed (replaced bare, never absorbed).
MERGE_START='<!-- lah:project-rules:start -->'
MERGE_END='<!-- lah:project-rules:end -->'
MERGE_HEADING=$'## Project Rules\n\n'

# Leading and trailing whitespace (newlines included), matching the JS side's String.trim().
trim_ws() {
  local t="$1"
  t="${t#"${t%%[![:space:]]*}"}"
  printf '%s' "${t%"${t##*[![:space:]]}"}"
}

# Instruction file: a divergent existing destination is preserved as .bak (or the next free .bak.N).
# mode "if-missing": an existing destination is left untouched (seed files).
# mode "merge": the divergent destination's rules also survive in context — a user file is merged
# as a "Project Rules" section, a managed file keeps its section across payload upgrades, and a
# file the harness itself deployed is replaced bare. Writing a byte-identical result is a no-op.
write_instruction() {
  local src="$1" dest="$2" mode="${3:-}"
  if [ "$mode" = "if-missing" ] && [ -e "$dest" ]; then return 0; fi
  mkdir -p "$(dirname "$dest")"
  if [ ! -e "$dest" ]; then cp "$src" "$dest"; return 0; fi
  if cmp -s "$src" "$dest"; then return 0; fi
  if [ "$mode" != "merge" ]; then
    cp "$dest" "$(backup_path "$dest")"
    cp "$src" "$dest"
    return 0
  fi
  local current section composed payload
  payload="$(cat "$src")"
  payload="${payload%"${payload##*[![:space:]]}"}"
  current="$(cat "$dest")"
  case "$current" in
    *"$MERGE_START"*)
      section="$current"
      section="${section#*"$MERGE_START"}"
      section="${section%%"$MERGE_END"*}"
      section="$(trim_ws "$section")"
      ;;
    *lean-agent-harness*|*"Single source of truth for all coding agents"*|*"# Claude Code Project Configuration"*)
      section=""
      ;;
    *)
      section="$(trim_ws "$current")"
      if [ -n "$section" ]; then section="${MERGE_HEADING}${section}"; fi
      ;;
  esac
  if [ -n "$section" ]; then
    composed="$(printf '%s\n\n%s\n%s\n%s\n' "$payload" "$MERGE_START" "$section" "$MERGE_END")"
    if printf '%s\n' "$composed" | cmp -s - "$dest"; then return 0; fi
    cp "$dest" "$(backup_path "$dest")"
    printf '%s\n' "$composed" > "$dest"
    return 0
  fi
  cp "$dest" "$(backup_path "$dest")"
  cp "$src" "$dest"
  return 0
}

# Skill folders omitted by --profile core (profile-extras.txt, shared with bin/cli.js).
EXCLUDED=""
if [ "$PROFILE" = "core" ] && [ -f "$SRC/profile-extras.txt" ]; then
  EXCLUDED="$(tr -d '\r' < "$SRC/profile-extras.txt" | grep -v '^#' | grep -v '^[[:space:]]*$' | tr '\n' ' ' || true)"
fi

# copy_dir <from> <to> [skip-extras]: copies the non-hidden top-level entries; dotfiles and dot directories
# (e.g. Finder's .DS_Store) are pruned at every depth from a staging copy, so nothing is ever deleted in <to>.
# With skip-extras, top-level entries listed in EXCLUDED are not copied either.
copy_dir() {
  mkdir -p "$2"
  local entry name stage
  for entry in "$1"/*; do
    name="$(basename "$entry")"
    if [ "${3:-}" = "skip-extras" ]; then
      case " $EXCLUDED " in *" $name "*) continue ;; esac
    fi
    stage="$(mktemp -d "${TMPDIR:-/tmp}/lah-stage.XXXXXX")"
    if ! cp -R "$entry" "$stage/" || ! find "$stage" -name '.*' -prune -exec rm -rf {} + || ! cp -R "$stage/$name" "$2/"; then
      rm -rf "$stage"
      return 1
    fi
    rm -rf "$stage"
  done
}

# through_link <deployed dir> <relative path>: true when a directory above the last component is a symlink.
through_link() {
  local walk="$1" rest="$2"
  while [[ "$rest" == */* ]]; do
    walk="$walk/${rest%%/*}"
    [ -L "$walk" ] && return 0
    rest="${rest#*/}"
  done
  return 1
}

# retire_stale <manifest src> <deployed dir>: delete the deployed copy of each retired.tsv path under <src>,
# only when it carries the marker line it shipped with (the file, or SKILL.md of a directory) and the
# package no longer ships it. A row must be exactly path<TAB>marker, with no empty, . or .. path segment;
# anything else is skipped, as is a path that goes through a symlinked directory. Mirrors bin/cli.js.
retire_stale() {
  local src="$1" dest="$2" line entry marker rel target probe
  [ -f "$SRC/retired.tsv" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ""|\#*) continue ;; esac
    entry="${line%%"$TAB"*}"
    case "$entry" in "$src"/*) ;; *) continue ;; esac
    rel="${entry#"$src"/}"
    case "$line" in *"$TAB"*) marker="${line#*"$TAB"}" ;; *) marker="" ;; esac
    case "$marker" in ""|*"$TAB"*) echo "retired.tsv: ignoring malformed row $line" >&2; continue ;; esac
    case "/$rel/" in //*|*//*|*/./*|*/../*) echo "retired.tsv: ignoring malformed row $line" >&2; continue ;; esac
    [ -e "$SRC/$entry" ] && continue
    through_link "$dest" "$rel" && continue
    target="$dest/$rel"
    if [ -d "$target" ]; then probe="$target/SKILL.md"; else probe="$target"; fi
    if [ -f "$probe" ] && grep -Fxq -- "$marker" "$probe"; then
      rm -r -- "$target"
      echo "  retired $rel"
    fi
  done < <(tr -d '\r' < "$SRC/retired.tsv")
}

is_selected() {
  [ "$1" = "core" ] && [ "$TARGET_MODE" = "local" ] && return 0
  case " $SELECTED " in *" $1 "*) return 0 ;; *) return 1 ;; esac
}

# 5. Deploy every manifest row of this scope whose target was selected
TAB="$(printf '\t')"
DEPLOYED=""
while IFS="$TAB" read -r scope tgt kind src dest mode; do
  case "$scope" in ""|\#*) continue ;; esac
  if [ "$scope" != "$TARGET_MODE" ] \
    && ! { [ "$GUARD" = true ] && [ "$scope" = "${TARGET_MODE}-guard" ]; } \
    && ! { [ "$MEMORY_HOOK" = true ] && [ "$scope" = "${TARGET_MODE}-memory" ]; }; then continue; fi
  is_selected "$tgt" || continue
  case "$kind" in
    file) write_instruction "$SRC/$src" "$BASE_DIR/$dest" "${mode:-}" ;;
    settings-hook) node "$SRC/guard/claude/merge-settings.js" "$SRC/$src" "$BASE_DIR/$dest" ;;
    opencode-permission) node "$SRC/guard/opencode/merge-permission.js" "$SRC/$src" "$BASE_DIR/$dest" ;;
    dir)
      if [ "$src" = "skills" ]; then copy_dir "$SRC/$src" "$BASE_DIR/$dest" skip-extras
      else copy_dir "$SRC/$src" "$BASE_DIR/$dest"; fi
      retire_stale "$src" "$BASE_DIR/$dest"
      ;;
  esac
  case " $DEPLOYED " in *" $tgt "*) ;; *) DEPLOYED="$DEPLOYED $tgt"; echo -e "  ${GREEN}✔${NC} $tgt" ;; esac
done < "$MANIFEST"

# 6. Models per stage (~/.config/lah/models.json): the copy above overwrote each model line, so write them back
MODELS_FAILED=false
if [ "$TARGET_MODE" = "global" ] && [ -f "$BASE_DIR/.config/lah/models.json" ]; then
  if command -v node >/dev/null 2>&1; then
    node "$SRC/bin/models.js" apply "$BASE_DIR" || MODELS_FAILED=true
  else
    echo "Los modelos de ~/.config/lah/models.json no se aplicaron: falta node." >&2
  fi
fi

echo -e "\n${GREEN}${BOLD}Listo.${NC} Despliegue completado con éxito.\n"
[ "$MODELS_FAILED" = false ] || exit 1
