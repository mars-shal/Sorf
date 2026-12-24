#!/bin/sh
# Start or stop the complete F.R.I.D.A.Y. development stack.
# Usage: ./launch.sh [start|stop|restart|status|logs]

set -u

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
LOG_DIR="$ROOT_DIR/log"
LOG_FILE="${FRIDAY_LOG_FILE:-$LOG_DIR/launch.log}"
PID_DIR="$LOG_DIR/pids"
OPENWA_DIR="$ROOT_DIR/tools/OpenWA"
OPENWA_COMPOSE="$OPENWA_DIR/docker-compose.dev.yml"

mkdir -p "$LOG_DIR" "$PID_DIR"
touch "$LOG_FILE"

timestamp() {
  date '+%Y-%m-%dT%H:%M:%S%z'
}

log() {
  message="[$(timestamp)] $*"
  printf '%s\n' "$message" | tee -a "$LOG_FILE"
}

fail() {
  log "ERROR: $*"
  exit 1
}

command_exists() {
  command -v "$1" >/dev/null 2>&1
}

require_command() {
  command_exists "$1" || fail "Required command not found: $1"
}

pid_file() {
  printf '%s/%s.pid' "$PID_DIR" "$1"
}

pid_is_running() {
  pid=$1
  kill -0 "$pid" 2>/dev/null
}

port_is_open() {
  port=$1
  if command_exists nc; then
    nc -z 127.0.0.1 "$port" >/dev/null 2>&1
    return $?
  fi
  if command_exists ss; then
    ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "(^|:)${port}$"
    return $?
  fi
  return 1
}

start_process() {
  name=$1
  port=$2
  shift 2
  pid_path=$(pid_file "$name")

  if port_is_open "$port"; then
    log "$name is already listening on port $port"
    return 0
  fi

  if [ -f "$pid_path" ] && pid_is_running "$(cat "$pid_path")"; then
    log "$name is already running (pid $(cat "$pid_path"))"
    return 0
  fi

  log "Starting $name"
  ( cd "$ROOT_DIR" && "$@" >>"$LOG_FILE" 2>&1 ) &
  pid=$!
  printf '%s\n' "$pid" >"$pid_path"
  sleep 1

  if ! pid_is_running "$pid" && ! port_is_open "$port"; then
    log "ERROR: $name exited during startup; see $LOG_FILE"
    return 1
  fi

  log "$name started (pid $pid)"
}

start_openwa() {
  require_command docker
  [ -f "$OPENWA_COMPOSE" ] || fail "OpenWA Compose file not found: $OPENWA_COMPOSE"

  if ! docker info >/dev/null 2>&1; then
    fail "Docker is installed but the Docker daemon is not reachable"
  fi

  log "Starting OpenWA API and dashboard with Docker Compose"
  (
    cd "$OPENWA_DIR" || exit 1
    docker compose -f "$OPENWA_COMPOSE" up -d --build
  ) >>"$LOG_FILE" 2>&1 || fail "OpenWA Docker Compose failed; see $LOG_FILE"
  log "OpenWA started: API http://127.0.0.1:2785, dashboard http://127.0.0.1:2886"
}

start_backend() {
  require_command bun
  start_process "backend" 9876 bun run server.ts
}

start_ui() {
  require_command npm
  [ -d "$ROOT_DIR/beatrice" ] || fail "Beatrice UI directory not found"
  start_process "beatrice-ui" 5173 sh -c "cd '$ROOT_DIR/beatrice' && exec npm run dev -- --host 127.0.0.1"
}

start_all() {
  log "Starting F.R.I.D.A.Y."
  start_openwa
  start_backend
  start_ui
  log "Startup complete"
}

stop_process() {
  name=$1
  pid_path=$(pid_file "$name")

  if [ ! -f "$pid_path" ]; then
    log "$name is not tracked as running"
    return 0
  fi

  pid=$(cat "$pid_path")
  if pid_is_running "$pid"; then
    log "Stopping $name (pid $pid)"
    kill "$pid" 2>/dev/null || true
    i=0
    while pid_is_running "$pid" && [ "$i" -lt 10 ]; do
      sleep 1
      i=$((i + 1))
    done
    if pid_is_running "$pid"; then
      log "Force stopping $name (pid $pid)"
      kill -9 "$pid" 2>/dev/null || true
    fi
  else
    log "$name is not running"
  fi
  rm -f "$pid_path"
}

stop_all() {
  log "Stopping F.R.I.D.A.Y."
  stop_process beatrice-ui
  stop_process backend

  if command_exists docker && [ -f "$OPENWA_COMPOSE" ]; then
    log "Stopping OpenWA Docker services"
    ( cd "$OPENWA_DIR" && docker compose -f "$OPENWA_COMPOSE" down ) >>"$LOG_FILE" 2>&1 || log "WARNING: Docker Compose shutdown failed"
  fi
  log "Shutdown complete"
}

status() {
  log "F.R.I.D.A.Y. status"
  for name in backend beatrice-ui; do
    pid_path=$(pid_file "$name")
    if [ -f "$pid_path" ] && pid_is_running "$(cat "$pid_path")"; then
      log "$name: running (pid $(cat "$pid_path"))"
    else
      log "$name: stopped"
    fi
  done

  if command_exists docker && [ -f "$OPENWA_COMPOSE" ]; then
    ( cd "$OPENWA_DIR" && docker compose -f "$OPENWA_COMPOSE" ps )
  else
    log "OpenWA: Docker unavailable"
  fi
}

case "${1:-start}" in
  start) start_all ;;
  stop) stop_all ;;
  restart) stop_all; start_all ;;
  status) status ;;
  logs) exec tail -n "${2:-100}" -f "$LOG_FILE" ;;
  *)
    printf 'Usage: %s [start|stop|restart|status|logs]\n' "$0"
    exit 2
    ;;
esac
