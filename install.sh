#!/bin/sh
# Sorf universal installer for Linux, macOS and WSL.
# Interactive in a terminal (styled with Charm gum); agent-friendly with --config or flags.
# Works via curl: clones Sorf when not already inside the repo.
set -eu

SORF_REPO_URL="${SORF_REPO_URL:-https://github.com/mars-shal/Sorf.git}"
SORF_DIR="${SORF_DIR:-$HOME/Sorf}"

# --- argument scan ---------------------------------------------------------
SKIP_DEPS=0
NO_INSTALL_MODE=0
NONINTERACTIVE=0
HAS_CONFIG=0
FORCE_INTERACTIVE=0
for arg in "$@"; do
  case "$arg" in
    --skip-deps) SKIP_DEPS=1 ;;
    --help|-h|--list-tools|--list-themes|--list-providers|--print-config|--dry-run) NO_INSTALL_MODE=1 ;;
    --non-interactive|--yes|-y) NONINTERACTIVE=1 ;;
    --config) HAS_CONFIG=1 ;;
    --interactive) FORCE_INTERACTIVE=1 ;;
  esac
done

# Decide whether to bootstrap gum (interactive terminals only).
WANT_GUM=1
if [ "${SORF_NO_GUM:-0}" = "1" ]; then WANT_GUM=0; fi
if [ ! -t 0 ] || [ ! -t 1 ]; then WANT_GUM=0; fi
if [ "$NO_INSTALL_MODE" -eq 1 ] || [ "$NONINTERACTIVE" -eq 1 ]; then WANT_GUM=0; fi
if [ "$HAS_CONFIG" -eq 1 ] && [ "$FORCE_INTERACTIVE" -ne 1 ]; then WANT_GUM=0; fi
# Explicit override for testing / CI bootstrap of gum even without a TTY.
if [ "${SORF_FORCE_GUM:-0}" = "1" ]; then WANT_GUM=1; fi

export PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v bun >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # Make nvm-managed node/npm visible too.
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi

# --- styling helpers (gum with plain fallback) -----------------------------
STYLE=0
refresh_style() {
  if [ "$WANT_GUM" -eq 1 ] && command -v gum >/dev/null 2>&1 && [ -t 1 ] && [ -t 0 ]; then
    STYLE=1
  else
    STYLE=0
  fi
}

section() {
  if [ "$STYLE" -eq 1 ]; then
    printf '\n'
    gum style --foreground 212 --bold "◆  $1"
  else
    printf '\n-- %s ----\n' "$1"
  fi
}

banner() {
  if [ "$STYLE" -eq 1 ]; then
    gum style --foreground 212 --border double --border-foreground 212 \
      --padding "1 4" --margin "1 2" --width 66 --align center \
      "S O R F" "Local-first desktop assistant" "Installer"
  elif [ -t 1 ] && [ "${SORF_BANNER_SHOWN:-0}" != "1" ]; then
    printf '\nSorf installer — local-first desktop assistant\n\n'
  fi
  export SORF_BANNER_SHOWN=1
}

fail() {
  if [ "$STYLE" -eq 1 ]; then
    printf '\n'
    gum style --foreground 196 --border normal --border-foreground 196 --padding "0 1" --margin "0 2" "Install failed" "$*" >&2
  else
    printf 'ERROR: %s\n' "$*" >&2
  fi
  exit 1
}

# Run a shell command with a gum spinner when available; keep output quiet
# (gum shows it if the command fails).
spin_step() {
  title=$1
  command_string=$2
  if [ "$STYLE" -eq 1 ]; then
    gum spin --spinner dot --title "$title" --spinner.foreground 212 --title.foreground 245 -- sh -c "$command_string" || return 1
  else
    printf '%s\n' "$title"
    sh -c "$command_string" || return 1
  fi
}

# --- gum bootstrap ----------------------------------------------------------
install_gum_binary() {
  gum_dir="${GUM_INSTALL_DIR:-$HOME/.local/bin}"
  mkdir -p "$gum_dir" 2>/dev/null || true

  tag="${GUM_VERSION:-}"
  if [ -z "$tag" ] && command -v curl >/dev/null 2>&1; then
    tag=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/charmbracelet/gum/releases/latest 2>/dev/null | sed 's#.*/tag/##' || true)
  fi
  if [ -z "$tag" ]; then tag="v2.0.2"; fi
  ver="${tag#v}"

  os=""
  arch=""
  case "$(uname -s 2>/dev/null || true)" in
    Linux) os="Linux" ;;
    Darwin) os="Darwin" ;;
  esac
  case "$(uname -m 2>/dev/null || true)" in
    x86_64|amd64) arch="x86_64" ;;
    aarch64|arm64) arch="arm64" ;;
    i386|i686) arch="i386" ;;
  esac

  if [ -n "$os" ] && [ -n "$arch" ] && command -v curl >/dev/null 2>&1 && command -v tar >/dev/null 2>&1; then
    tmpdir=$(mktemp -d 2>/dev/null || printf '/tmp/sorf-gum-%s' "$$")
    mkdir -p "$tmpdir"
    url="https://github.com/charmbracelet/gum/releases/download/${tag}/gum_${ver}_${os}_${arch}.tar.gz"
    if curl -fsSL --connect-timeout 10 --max-time 90 "$url" -o "$tmpdir/gum.tar.gz" 2>/dev/null; then
      if tar -xzf "$tmpdir/gum.tar.gz" -C "$tmpdir" 2>/dev/null; then
        bin=$(find "$tmpdir" -type f -name gum 2>/dev/null | head -n 1 || true)
        if [ -n "$bin" ] && [ -f "$bin" ]; then
          cp "$bin" "$gum_dir/gum" 2>/dev/null || true
          chmod +x "$gum_dir/gum" 2>/dev/null || true
        fi
      fi
    fi
    rm -rf "$tmpdir"
  fi

  export PATH="$gum_dir:$PATH"
  if ! command -v gum >/dev/null 2>&1 && command -v go >/dev/null 2>&1; then
    GOBIN="$gum_dir" go install charm.land/gum/v2@latest >/dev/null 2>&1 || true
  fi
  command -v gum >/dev/null 2>&1
}

ensure_gum() {
  if command -v gum >/dev/null 2>&1; then
    refresh_style
    return 0
  fi
  if [ "$WANT_GUM" -ne 1 ]; then
    refresh_style
    return 0
  fi
  printf 'Installing gum (Charm CLI) for the installer UI...\n' >&2
  if install_gum_binary; then
    export PATH="${GUM_INSTALL_DIR:-$HOME/.local/bin}:$PATH"
  else
    printf 'Could not install gum — continuing with the plain installer UI.\n' >&2
  fi
  refresh_style
}

# --- locate / fetch repository ---------------------------------------------
SELF_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || pwd)
if [ "${SORF_BANNER_SHOWN:-0}" != "1" ]; then ensure_gum; fi
if [ "${SORF_BANNER_SHOWN:-0}" != "1" ]; then banner; fi

if [ ! -f "$SELF_DIR/installer/wizard.ts" ]; then
  command -v git >/dev/null 2>&1 || fail "git is required to clone Sorf. Install git, or download the repo manually and run ./install.sh inside it."
  section "Fetching Sorf"
  if [ -f "$SORF_DIR/installer/wizard.ts" ]; then
    printf 'Using existing checkout at %s\n' "$SORF_DIR"
  elif [ -d "$SORF_DIR/.git" ]; then
    spin_step "Updating Sorf at $SORF_DIR" "git -C '$SORF_DIR' pull --ff-only" || true
  else
    spin_step "Cloning Sorf from GitHub" "git clone '$SORF_REPO_URL' '$SORF_DIR'" || fail "git clone $SORF_REPO_URL failed."
  fi
  [ -f "$SORF_DIR/install.sh" ] || fail "Cloned repository is missing install.sh"
  SORF_BANNER_SHOWN=1 exec sh "$SORF_DIR/install.sh" "$@"
fi

ROOT="$SELF_DIR"
cd "$ROOT"

# --- Bun runtime -----------------------------------------------------------
if ! command -v bun >/dev/null 2>&1; then
  if [ "$NO_INSTALL_MODE" -eq 1 ]; then
    printf 'Bun is required to run the installer. Install it first:\n  curl -fsSL https://bun.sh/install | bash\nthen rerun: ./install.sh %s\n' "$*"
    exit 0
  fi
  section "Runtime"
  command -v curl >/dev/null 2>&1 || fail "curl is required to install Bun (or install Bun manually from https://bun.sh)."
  spin_step "Installing Bun runtime" "curl -fsSL https://bun.sh/install | bash" || fail "Bun installation failed. Install Bun manually from https://bun.sh and rerun."
  export PATH="$HOME/.bun/bin:$PATH"
  command -v bun >/dev/null 2>&1 || fail "Bun was installed but is not on PATH."
fi

# --- dependencies -----------------------------------------------------------
if [ "$SKIP_DEPS" -eq 0 ] && [ "$NO_INSTALL_MODE" -eq 0 ]; then
  if ! command -v npm >/dev/null 2>&1; then
    fail "Node.js 18+ (npm) is required for the desktop UI. Install Node from https://nodejs.org and rerun. Or rerun with --skip-deps to configure first."
  fi
  section "Dependencies"
  if [ ! -d "$ROOT/node_modules" ]; then
    spin_step "Installing backend dependencies (bun)" "cd '$ROOT' && bun install" || fail "bun install failed."
  fi
  if [ ! -d "$ROOT/beatrice/node_modules" ]; then
    spin_step "Installing desktop UI dependencies (npm)" "cd '$ROOT/beatrice' && npm install --no-audit --no-fund" || fail "npm install in beatrice failed."
  fi
fi

exec bun run "$ROOT/installer/wizard.ts" --root "$ROOT" "$@"
