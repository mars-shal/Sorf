#!/bin/sh
# Focused social setup: connect Google read-only (Gmail/Calendar/Drive) and/or
# Instagram read-only for Sorf. Prompts hidden for passwords; writes .env and
# database/* files with owner-only permissions.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$ROOT"
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH"

USE_GUM=0
if command -v gum >/dev/null 2>&1 && [ -t 0 ] && [ -t 1 ]; then USE_GUM=1; fi

ask() {
  prompt=$1; default=${2:-}
  if [ "$USE_GUM" -eq 1 ]; then
    if [ -n "$default" ]; then
      gum input --header "$prompt" --value "$default" --width 72 --prompt "> " --prompt.foreground 212 --header.foreground 141
    else
      gum input --header "$prompt" --placeholder "Type here…" --width 72 --prompt "> " --prompt.foreground 212 --header.foreground 141
    fi
  else
    if [ -n "$default" ]; then printf '%s [%s]: ' "$prompt" "$default"; else printf '%s: ' "$prompt"; fi
    IFS= read -r answer || answer=""
    printf '%s' "${answer:-$default}"
  fi
}

ask_hidden() {
  prompt=$1
  if [ "$USE_GUM" -eq 1 ]; then
    gum input --password --header "$prompt" --placeholder "Hidden input" --width 72 --prompt "> " --prompt.foreground 212 --header.foreground 141
  else
    printf '%s: ' "$prompt" >&2
    stty -echo 2>/dev/null || true
    IFS= read -r answer || answer=""
    stty echo 2>/dev/null || true
    printf '\n' >&2
    printf '%s' "$answer"
  fi
}

confirm() {
  prompt=$1; default=${2:-yes}
  if [ "$USE_GUM" -eq 1 ]; then
    if [ "$default" = "yes" ]; then sel=Yes; else sel=No; fi
    [ "$(gum choose --header "$prompt" --selected "$sel" --limit 1 --cursor.foreground 212 --header.foreground 141 Yes No)" = "Yes" ]
  else
    if [ "$default" = "yes" ]; then printf '%s [Y/n]: ' "$prompt"; else printf '%s [y/N]: ' "$prompt"; fi
    IFS= read -r answer || answer=""
    case "${answer:-$default}" in y|Y|yes|YES) return 0;; *) return 1;; esac
  fi
}

section() {
  if [ "$USE_GUM" -eq 1 ]; then
    printf '\n'
    gum style --foreground 212 --bold "◆  $1"
  else
    printf '\n== %s ==\n' "$1"
  fi
}

upsert_env() {
  # usage: upsert_env KEY value
  python3 - "$ROOT/.env" "$1" "$2" <<'PY'
import sys, json, os
path, key, value = sys.argv[1], sys.argv[2], sys.argv[3]
lines = open(path).read().splitlines() if os.path.exists(path) else []
found = False
out = []
for line in lines:
    if line.strip().startswith(key + "="):
        out.append(f"{key}={json.dumps(value)}")
        found = True
    else:
        out.append(line)
if not found:
    out.append(f"{key}={json.dumps(value)}")
with open(path, "w") as f:
    f.write("\n".join(out) + "\n")
try:
    os.chmod(path, 0o600)
except Exception:
    pass
PY
}

setup_google() {
  section "Google (read-only Gmail · Calendar · Drive)"
  if [ -f database/google-token.json ] && [ -f database/client_secret.json ]; then
    if ! confirm "Google is already connected. Reconnect now?" no; then
      printf 'Keeping existing Google connection.\n'
      return 0
    fi
  fi
  printf 'In Google Cloud Console: create/select a project → APIs & Services →\n'
  printf 'Credentials → Create credentials → OAuth client ID → Desktop app, then\n'
  printf 'download the JSON (it must contain both client_id and client_secret).\n\n'
  printf 'Enable Gmail API, Google Calendar API and Google Drive API for that project.\n\n'
  default_path=""
  for candidate in "$HOME"/Downloads/client_secret*.json; do
    [ -f "$candidate" ] || continue
    if python3 - "$candidate" <<'PY' 2>/dev/null
import json,sys
d=json.load(open(sys.argv[1]))
e=d.get('installed') or {}
sys.exit(0 if e.get('client_id') and e.get('client_secret') else 1)
PY
    then default_path="$candidate"; fi
  done
  if [ -z "$default_path" ]; then
    printf 'Opening Google Cloud credentials page in your browser...\n'
    if command -v xdg-open >/dev/null 2>&1; then
      (xdg-open "https://console.cloud.google.com/apis/credentials" >/dev/null 2>&1 &) || true
    fi
  fi
  client_path=$(ask "Path to OAuth desktop client JSON" "$default_path")
  case "$client_path" in
    "~/"*) client_path="$HOME/${client_path#\~/}" ;;
    "~") client_path="$HOME" ;;
  esac
  if [ ! -f "$client_path" ]; then
    printf 'No file found at: %s\n' "$client_path" >&2
    return 1
  fi
  if ! python3 - "$client_path" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
e=d.get('installed') or {}
if not e.get('client_id') or not e.get('client_secret'):
    print("That JSON is missing installed.client_id or installed.client_secret. It is not a complete Desktop OAuth client file.", file=sys.stderr)
    sys.exit(1)
PY
  then
    return 1
  fi
  cp "$client_path" database/client_secret.json
  chmod 600 database/client_secret.json
  printf 'Saved client JSON to database/client_secret.json (mode 600).\n'
  printf 'Opening Google consent in your browser — approve read-only access to Gmail, Calendar and Drive...\n'
  if ! bun run util/googleAuth.ts; then
    printf 'Google authorization did not complete. Re-run ./setup-social.sh and choose Google to try again.\n' >&2
    return 1
  fi
  if [ ! -f database/google-token.json ]; then
    printf 'No Google token was saved. Check that the OAuth client is a Desktop app client.\n' >&2
    return 1
  fi
  chmod 600 database/google-token.json || true
  printf 'Verifying Google connection...\n'
  if bun -e '
import { getGoogleAuthClient } from "./util/googleAuth";
import { google } from "googleapis";
const auth = await getGoogleAuthClient();
const gmail = google.gmail({ version: "v1", auth });
const profile = await gmail.users.getProfile({ userId: "me" });
console.log(`Google connected: ${profile.data.emailAddress ?? "account"} (${profile.data.messagesTotal ?? "?"} messages)`);
' 2>&1; then
    printf 'Google setup complete. Restart Sorf to use Gmail/Calendar/Drive tools.\n'
  else
    printf 'Token saved but verification failed; check the error above.\n' >&2
    return 1
  fi
}

setup_instagram() {
  section "Instagram (read-only)"
  printf 'Use a dedicated Instagram account if possible. The password is typed hidden,\n'
  printf 'written only to .env (mode 600), and never committed.\n\n'
  username=$(ask "Instagram username (without @)" "")
  if [ -z "$username" ]; then printf 'Username is required.\n' >&2; return 1; fi
  username=$(printf '%s' "$username" | tr -d '[:space:]' | sed 's/^@//')
  password=$(ask_hidden "Instagram password for @$username")
  if [ -z "$password" ]; then printf 'Password is required.\n' >&2; return 1; fi
  if [ ! -x tools/instagram/.venv/bin/python ]; then
    printf 'Instagram Python venv missing at tools/instagram/.venv. Re-run the installer or create it with instagrapi.\n' >&2
    return 1
  fi
  upsert_env IG_USERNAME "$username"
  upsert_env IG_PASSWORD "$password"
  printf 'Saved IG_USERNAME / IG_PASSWORD to .env (mode 600). Logging in with instagrapi...\n'
  if tools/instagram/.venv/bin/python tools/instagram/setup_login.py; then
    printf 'Instagram setup complete. Session saved to database/instagram-session.json.\n'
    printf 'Restart Sorf to pick up the new credentials.\n'
  else
    printf 'Instagram login failed. Check the message above (2FA/challenge may need a code).\n' >&2
    return 1
  fi
}

if [ "$USE_GUM" -eq 1 ]; then
  gum style --foreground 212 --border double --border-foreground 212 --padding "1 3" --margin "1 2" --width 66 --align center "S O R F" "Social setup" "Google · Instagram"
fi
case "${1:-}" in
  google|"Google only") choice="Google only" ;;
  instagram|"Instagram only") choice="Instagram only" ;;
  both|"Both") choice="Both" ;;
  *)
    printf '\nChoose what to set up:\n'
    if [ "$USE_GUM" -eq 1 ]; then
      choice=$(gum choose --header "What should we connect?" --selected "Both" --limit 1 --cursor.foreground 212 --header.foreground 141 "Both" "Google only" "Instagram only")
    else
      printf '  1) Both\n  2) Google only\n  3) Instagram only\n'
      printf 'Choose [1]: '; IFS= read -r pick || pick=1
      case "${pick:-1}" in 2) choice="Google only";; 3) choice="Instagram only";; *) choice="Both";; esac
    fi
    ;;
esac

case "$choice" in
  "Google only") setup_google ;;
  "Instagram only") setup_instagram ;;
  *) setup_google || true; setup_instagram || true ;;
esac
