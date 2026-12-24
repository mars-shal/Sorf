#!/bin/sh
# Sorf universal installer for Linux, macOS and WSL.
# Interactive in a terminal; agent-friendly with --config <file> or flags.
# Also works via curl: it clones Sorf if it is not already inside the repo.
set -eu

SORF_REPO_URL="${SORF_REPO_URL:-https://github.com/mars-shal/Sorf.git}"
SORF_DIR="${SORF_DIR:-$HOME/Sorf}"

SELF_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || pwd)
if [ ! -f "$SELF_DIR/installer/wizard.ts" ]; then
  echo "Sorf installer: repository files not found — fetching from $SORF_REPO_URL ..."
  if ! command -v git >/dev/null 2>&1; then
    echo "ERROR: git is required to clone Sorf. Install git, or download the repo manually and run ./install.sh inside it." >&2
    exit 1
  fi
  if [ -f "$SORF_DIR/installer/wizard.ts" ]; then
    echo "Using existing checkout at $SORF_DIR"
  elif [ -d "$SORF_DIR/.git" ]; then
    git -C "$SORF_DIR" pull --ff-only || true
  else
    git clone "$SORF_REPO_URL" "$SORF_DIR"
  fi
  if [ ! -f "$SORF_DIR/install.sh" ]; then
    echo "ERROR: cloned repository is missing install.sh" >&2
    exit 1
  fi
  exec sh "$SORF_DIR/install.sh" "$@"
fi

ROOT="$SELF_DIR"
cd "$ROOT"

SKIP_DEPS=0
NO_INSTALL_MODE=0
for arg in "$@"; do
  case "$arg" in
    --skip-deps) SKIP_DEPS=1 ;;
    --help|-h|--list-tools|--list-themes|--list-providers|--print-config|--dry-run) NO_INSTALL_MODE=1 ;;
  esac
done

export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:$PATH"
if ! command -v bun >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi

if ! command -v bun >/dev/null 2>&1; then
  if [ "$NO_INSTALL_MODE" -eq 1 ]; then
    echo "Bun is required to run the installer. Install it first:"
    echo "  curl -fsSL https://bun.sh/install | bash"
    echo "then rerun: ./install.sh $*"
    exit 0
  fi
  echo "Bun not found — installing Bun to ~/.bun ..."
  if ! command -v curl >/dev/null 2>&1; then
    echo "ERROR: curl is required to install Bun (or install Bun manually from https://bun.sh)." >&2
    exit 1
  fi
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
  if ! command -v bun >/dev/null 2>&1; then
    echo "ERROR: Bun installation failed. Install Bun manually from https://bun.sh and rerun." >&2
    exit 1
  fi
fi

if [ "$SKIP_DEPS" -eq 0 ] && [ "$NO_INSTALL_MODE" -eq 0 ]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "ERROR: Node.js 18+ (npm) is required for the desktop UI. Install Node from https://nodejs.org and rerun." >&2
    echo "Or rerun with --skip-deps if you want to configure first." >&2
    exit 1
  fi
  if [ ! -d "$ROOT/node_modules" ]; then
    echo "Installing backend dependencies with bun..."
    bun install
  fi
  if [ ! -d "$ROOT/beatrice/node_modules" ]; then
    echo "Installing desktop UI dependencies with npm..."
    (cd "$ROOT/beatrice" && npm install --no-audit --no-fund)
  fi
fi

exec bun run "$ROOT/installer/wizard.ts" --root "$ROOT" "$@"
