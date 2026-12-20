#!/usr/bin/env bash
# Lean Agent Harness — installer for `curl | bash`. Downloads the package, verifies it and hands over to bin/cli.js.
set -euo pipefail

REPO="${GITHUB_REPO:-lnardev/lean-agent-harness}"
BRANCH="${GITHUB_BRANCH:-main}"
# LAH_VERSION pins a release tag (X.Y.Z) instead of the branch; LAH_SHA256 verifies the downloaded archive;
# LAH_ARCHIVE_URL overrides the download URL (mirrors, tests); LAH_SOURCE installs from a local directory.

NODE_MAJOR=""
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node --version)"
  NODE_MAJOR="${NODE_MAJOR#v}"
  NODE_MAJOR="${NODE_MAJOR%%.*}"
fi
if ! [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || [ "$NODE_MAJOR" -lt 24 ]; then
  echo "El instalador necesita Node.js 24 o posterior. No se instaló nada." >&2
  exit 1
fi

if [ -n "${LAH_SOURCE:-}" ] && [ -d "$LAH_SOURCE" ]; then
  SRC="$LAH_SOURCE"
  echo "Fuente: $SRC (override local)"
else
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/lah.XXXXXX")"
  trap 'rm -rf "$WORK"' EXIT
  SRC="$WORK/src"
  ARCHIVE="$WORK/archive.tar.gz"
  mkdir "$SRC"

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

  echo "Descargando arnés desde ${ARCHIVE_URL}..."
  curl -fsSL "$ARCHIVE_URL" -o "$ARCHIVE"

  if [ -n "${LAH_SHA256:-}" ]; then
    if command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum "$ARCHIVE" | cut -d' ' -f1)"
    else actual="$(shasum -a 256 "$ARCHIVE" | cut -d' ' -f1)"; fi
    expected="$(printf '%s' "$LAH_SHA256" | tr 'A-F' 'a-f')"
    if [ "$actual" != "$expected" ]; then
      echo "Checksum SHA-256 no coincide: se esperaba ${expected} y se obtuvo ${actual}. No se instaló nada." >&2
      exit 1
    fi
    echo "Checksum SHA-256 verificado."
  else
    echo "LAH_SHA256 no definido: el arnés se instala sin verificar el checksum."
  fi

  tar -xzf "$ARCHIVE" -C "$SRC" --strip-components=1
fi

[ -f "$SRC/bin/cli.js" ] || { echo "La fuente no contiene bin/cli.js: $SRC. No se instaló nada." >&2; exit 1; }
# Releases up to 3.9.1 pinned with LAH_VERSION have a cli.js without --auto: their own installer does the work.
if ! grep -q -- '--auto' "$SRC/bin/cli.js"; then
  LAH_SOURCE="$SRC" bash "$SRC/install.sh" "$@"
  exit
fi

# Defaults: detected environments, in the user home. --guard and --memory-hook never pick the scope by themselves.
scope=""
strategy=""
for arg in "$@"; do
  case "$arg" in
    --global|-g|--local|-l|--guard|--memory-hook) scope="given" ;;
    --all|--auto) strategy="given" ;;
  esac
done
if [ -z "$scope" ]; then set -- --global "$@"; fi
if [ -z "$strategy" ]; then set -- --auto "$@"; fi

node "$SRC/bin/cli.js" "$@"
