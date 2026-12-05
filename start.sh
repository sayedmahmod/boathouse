#!/usr/bin/env bash
# Start Boathouse: FastAPI gateway + Next.js UI.
#
# Prerequisites: the open-lakehouse Docker stack is up (Unity Catalog on 8081,
# Spark Connect on 15002, SeaweedFS on 8333).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API_PORT="${API_PORT:-8090}"
UI_PORT="${UI_PORT:-3002}"

cleanup() {
  [[ -n "${API_PID:-}" ]] && kill "$API_PID" 2>/dev/null || true
  [[ -n "${UI_PID:-}" ]] && kill "$UI_PID" 2>/dev/null || true
  [[ -n "${API_PID:-}" ]] && wait "$API_PID" 2>/dev/null || true
  [[ -n "${UI_PID:-}" ]] && wait "$UI_PID" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ ! -d "$ROOT/backend/.venv" ]]; then
  echo "Creating the backend virtualenv..."
  (cd "$ROOT/backend" && uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r requirements.txt)
fi

if [[ ! -d "$ROOT/frontend/node_modules" ]]; then
  echo "Installing frontend dependencies..."
  (cd "$ROOT/frontend" && npm ci)
fi

"$ROOT/backend/.venv/bin/python" - "$API_PORT" "$UI_PORT" <<'PY'
import socket
import sys

try:
    api, ui = map(int, sys.argv[1:])
    if api == ui or not (1 <= api <= 65535 and 1 <= ui <= 65535):
        raise ValueError
except ValueError:
    sys.exit("API_PORT and UI_PORT must be distinct ports between 1 and 65535.")

for port in (api, ui):
    with socket.socket() as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind(("127.0.0.1", port))
        except OSError as exc:
            sys.exit(f"Cannot start the workspace on port {port}: {exc.strerror}")
PY

wait_ready() {
  local pid="$1" url="$2" timeout="$3" service="$4"
  local deadline=$((SECONDS + timeout))
  while kill -0 "$pid" 2>/dev/null && (( SECONDS < deadline )); do
    if curl -sf -m 5 "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  echo "$service did not start. Check its output above." >&2
  return 1
}

echo "Starting workspace API on :$API_PORT"
(cd "$ROOT/backend" && exec .venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port "$API_PORT") &
API_PID=$!

wait_ready "$API_PID" "http://127.0.0.1:$API_PORT/api/health" 30 "Workspace API"
echo "Workspace API ready."

echo "Starting UI on :$UI_PORT"
(cd "$ROOT/frontend" && export LAKEHOUSE_API_URL="http://127.0.0.1:$API_PORT" &&
  exec node_modules/.bin/next dev --webpack --hostname 127.0.0.1 --port "$UI_PORT") &
UI_PID=$!

wait_ready "$UI_PID" "http://127.0.0.1:$UI_PORT/api/health" 120 "Workspace UI"
echo
echo "  Boathouse →  http://127.0.0.1:$UI_PORT"
echo

while kill -0 "$API_PID" 2>/dev/null && kill -0 "$UI_PID" 2>/dev/null; do
  sleep 1
done
if kill -0 "$API_PID" 2>/dev/null; then
  wait "$UI_PID"
else
  wait "$API_PID"
fi
