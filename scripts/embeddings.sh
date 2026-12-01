#!/usr/bin/env bash
# The small local embedding model used by note recall.
#
# bge-small-en-v1.5 (36 MB, 384-d) runs under the same llama-server binary as
# the chat model, so there is nothing new to install. Recall uses it when it
# answers and falls back to word matching when it does not, so this service is
# allowed to be down: the brain never waits on it.
#
#   scripts/embeddings.sh start|stop|status
set -uo pipefail

REPO_ROOT="${PREYAS_REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
DRIVE="${PREYAS_DRIVE:-/Volumes/Agent}"
MODEL="${PREYAS_EMBEDDINGS_MODEL:-$DRIVE/agent/models/embeddings/bge-small-en-v1.5-q8_0.gguf}"
PORT="${PREYAS_EMBEDDINGS_PORT:-8792}"
LLAMA="${PREYAS_LLAMA_SERVER:-$HOME/.local/bin/llama-server}"
LOG_DIR="$DRIVE/agent/logs/preyas"
PID_FILE="$LOG_DIR/embeddings.pid"
LOG_FILE="$LOG_DIR/embeddings.log"

health() { curl -sf --max-time 3 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; }

running_pid() {
  [[ -r "$PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null && { printf '%s' "$pid"; return 0; }
  return 1
}

start() {
  if health; then
    printf 'embeddings already answering on :%s\n' "$PORT"
    return 0
  fi
  if [[ ! -x "$LLAMA" ]]; then
    printf 'llama-server not found at %s\n' "$LLAMA" >&2
    return 1
  fi
  if [[ ! -r "$MODEL" ]]; then
    printf 'embedding model not found at %s\n' "$MODEL" >&2
    return 1
  fi
  mkdir -p "$LOG_DIR"
  nohup "$LLAMA" --model "$MODEL" --embeddings --pooling mean \
    --host 127.0.0.1 --port "$PORT" --ctx-size 512 \
    --batch-size 512 --ubatch-size 512 --threads 4 >>"$LOG_FILE" 2>&1 </dev/null &
  printf '%s' "$!" > "$PID_FILE"
  for _ in $(seq 1 30); do
    health && { printf 'embeddings up on :%s\n' "$PORT"; return 0; }
    sleep 1
  done
  printf 'embeddings did not answer on :%s (see %s)\n' "$PORT" "$LOG_FILE" >&2
  return 1
}

stop() {
  local pid
  if pid="$(running_pid)"; then
    kill "$pid" 2>/dev/null || true
    printf 'embeddings stopped\n'
  else
    printf 'embeddings not running\n'
  fi
  rm -f "$PID_FILE"
}

status() {
  if health; then
    printf 'embeddings up on :%s\n' "$PORT"
  else
    printf 'embeddings down\n'
    return 1
  fi
}

case "${1:-status}" in
  start) start ;;
  stop) stop ;;
  status) status ;;
  *) printf 'usage: %s start|stop|status\n' "$0" >&2; exit 2 ;;
esac
