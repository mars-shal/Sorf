#!/usr/bin/env bash
set -u

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OPENWA_DIR="$ROOT_DIR/tools/OpenWA"
LOG_DIR="$ROOT_DIR/log"
TTS_DIR="$ROOT_DIR/tts"
SERVICES_ONLY=0

if [[ "${1:-}" == "--services-only" ]]; then
  SERVICES_ONLY=1
fi

mkdir -p "$LOG_DIR"
touch "$LOG_DIR/background.log"

exec >>"$LOG_DIR/background.log" 2>&1

log() {
  printf '[background] %s\n' "$*"
}

command_exists() {
  command -v "$1" >/dev/null 2>&1
}

port_open() {
  local port="$1"
  if command_exists nc; then
    nc -z 127.0.0.1 "$port" >/dev/null 2>&1
    return $?
  fi

  if command_exists ss; then
    ss -ltn | awk '{print $4}' | grep -q ":$port$"
    return $?
  fi

  return 1
}

start_openwa() {
  if [[ ! -d "$OPENWA_DIR" ]]; then
    log "OpenWA directory not found. Skipping OpenWA setup."
    return
  fi

  if ! command_exists docker; then
    log "docker not found. Skipping OpenWA."
    return
  fi

  log "Starting OpenWA"
  (
    cd "$OPENWA_DIR" &&
    docker compose -f docker-compose.dev.yml up -d
  )
}

warm_kokoro() {
  if [[ "${TTS_LOCAL_ENABLED:-1}" == "0" ]]; then
    log "Kokoro warmup disabled by TTS_LOCAL_ENABLED=0"
    return
  fi

  if [[ ! -f "$TTS_DIR/kokoro_server.py" ]]; then
    log "Kokoro server not found. Skipping Kokoro warmup."
    return
  fi

  local python="python3"
  if [[ -x "$TTS_DIR/.venv/bin/python" ]]; then
    python="$TTS_DIR/.venv/bin/python"
  elif ! command_exists python3; then
    log "python3 not found. Kokoro warmup skipped."
    return
  fi

  log "Warming Kokoro TTS"
  if command_exists setsid; then
    setsid -f bash -lc "cd '$ROOT_DIR' && printf '%s\n' '{\"text\":\"Hello.\",\"id\":\"background-warmup\",\"stream\":true}' | KOKORO_PREWARM=0 '$python' '$TTS_DIR/kokoro_server.py' >> '$LOG_DIR/kokoro.log' 2>&1"
  else
    (
      cd "$ROOT_DIR" &&
      printf '%s\n' '{"text":"Hello.","id":"background-warmup","stream":true}' | KOKORO_PREWARM=0 "$python" "$TTS_DIR/kokoro_server.py" >> "$LOG_DIR/kokoro.log" 2>&1
    ) &
  fi
}

start_backend() {
  if port_open 9876; then
    log "Backend already listening on 9876"
    return
  fi

  if ! command_exists bun; then
    log "bun not found. Backend not started."
    return
  fi

  log "Starting backend on ws://localhost:9876"
  if command_exists setsid; then
    setsid -f bash -lc "cd '$ROOT_DIR' && exec bun run server.ts >> '$LOG_DIR/backend.log' 2>&1"
  else
    (
      cd "$ROOT_DIR" &&
      nohup bun run server.ts >> "$LOG_DIR/backend.log" 2>&1 < /dev/null &
    )
  fi
}

start_ui() {
  if port_open 5173; then
    log "UI already listening on 5173"
    return
  fi

  if ! command_exists npm; then
    log "npm not found. UI not started."
    return
  fi

  log "Starting Beatrice UI on http://localhost:5173"
  if command_exists setsid; then
    setsid -f bash -lc "cd '$ROOT_DIR/beatrice' && exec npm run dev -- --host 127.0.0.1 >> '$LOG_DIR/beatrice-ui.log' 2>&1"
  else
    (
      cd "$ROOT_DIR/beatrice" &&
      nohup npm run dev -- --host 127.0.0.1 >> "$LOG_DIR/beatrice-ui.log" 2>&1 < /dev/null &
    )
  fi
}

log "Starting background services"
start_openwa
warm_kokoro

if [[ "$SERVICES_ONLY" -eq 0 ]]; then
  start_backend
  start_ui
fi

log "Startup request complete"
