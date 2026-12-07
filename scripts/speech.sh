#!/bin/bash
# Local speech for lalala: Parakeet (speech-to-text) and Kokoro (text-to-speech) on MLX, on
# 127.0.0.1:${LALALA_LOCAL_PORT:-5797}. The lalala server forwards /__lalala/local/* to it, so the
# browser never talks to this port.
#
#   scripts/speech.sh          run in the foreground (npm run speech)
#   scripts/speech.sh start    start in the background unless it already answers or is starting
#   scripts/speech.sh stop     stop the one started in the background
#
# One model is ~2 GB of memory, so there is never a second one per port, and only the shared port
# (5797) outlives what started it. On any other port (a test or worktree lalala) the server is its
# starter's own: a watchdog stops it once that process ($LALALA_SPEECH_OWNER, else the caller) is
# gone, kill -9 included.
#
# The venv and the models (~2.6 GB, downloaded once) live in $LALALA_SPEECH_HOME
# (default ~/.cache/lalala), and so do the background log and PID file.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$ROOT/.env" ] && set -a && . "$ROOT/.env" && set +a
HERE="$ROOT/scripts/speech"
HOME_DIR="${LALALA_SPEECH_HOME:-$HOME/.cache/lalala}"
SHARED_PORT=5797
PORT="${LALALA_LOCAL_PORT:-$SHARED_PORT}"
PID_FILE="$HOME_DIR/speech-$PORT.pid"
LOG_FILE="$HOME_DIR/speech-$PORT.log"
mkdir -p "$HOME_DIR"

answers() { curl -fsS -m 2 "http://127.0.0.1:$PORT/health" 2>/dev/null | grep -q "\"ready\""; }

alive() { [ -n "${1:-}" ] && kill -0 "$1" 2>/dev/null; }
# Alive and a speech server: a stale PID file's number may belong to something else by now.
ours() { alive "${1:-}" && [[ "$(ps -o command= -p "$1" 2>/dev/null)" == *speech* ]]; }

case "${1:-}" in
  stop)
    if [ -s "$PID_FILE" ] && pid="$(cat "$PID_FILE")" && ours "$pid" && kill "$pid" 2>/dev/null; then
      for _ in $(seq 50); do alive "$pid" || break; sleep 0.1; done
      alive "$pid" && kill -9 "$pid" 2>/dev/null
      echo "Stopped local speech on $PORT."
    fi
    rm -f "$PID_FILE"
    exit 0
    ;;
  start)
    if answers; then exit 0; fi
    # Still loading (the first start takes minutes): the same server, never a second model.
    if [ -s "$PID_FILE" ] && ours "$(cat "$PID_FILE")"; then exit 0; fi
    # Through bash: lalala.talk writes this file through T3 Code, which leaves it not executable.
    nohup bash "$0" >>"$LOG_FILE" 2>&1 </dev/null &
    server=$!
    echo "$server" >"$PID_FILE"
    if [ "$PORT" != "$SHARED_PORT" ]; then
      nohup bash "$0" watch "$server" "${LALALA_SPEECH_OWNER:-$PPID}" >>"$LOG_FILE" 2>&1 </dev/null &
    fi
    echo "Local speech starting on 127.0.0.1:$PORT (log $LOG_FILE)."
    exit 0
    ;;
  watch)
    # Internal (from start): stop server $2 once its owner $3 is gone.
    server="$2" owner="$3"
    while alive "$server"; do
      if ! alive "$owner"; then
        echo "Its lalala ($owner) is gone: stopping local speech on $PORT."
        [ "$(cat "$PID_FILE" 2>/dev/null)" = "$server" ] && exec bash "$0" stop
        kill "$server" 2>/dev/null
        exit 0
      fi
      sleep 2
    done
    exit 0
    ;;
esac

[ "$(uname -sm)" = "Darwin arm64" ] || { echo "Local speech needs an Apple Silicon Mac (MLX)." >&2; exit 1; }
command -v uv >/dev/null || { echo "Local speech needs uv (https://docs.astral.sh/uv/)." >&2; exit 1; }

# The venv is rebuilt whenever requirements.txt changes.
VENV="$HOME_DIR/venv"
STAMP="$VENV/.lalala-requirements"
if ! cmp -s "$HERE/requirements.txt" "$STAMP" 2>/dev/null; then
  echo "Preparing the local speech venv in $VENV ..."
  rm -rf "$VENV"
  uv venv -q -p 3.12 "$VENV"
  VIRTUAL_ENV="$VENV" uv pip install -q -r "$HERE/requirements.txt"
  cp "$HERE/requirements.txt" "$STAMP"
fi

export HF_HUB_CACHE="$HOME_DIR/hf" HF_XET_CACHE="$HOME_DIR/xet" HF_HUB_DISABLE_TELEMETRY=1 LALALA_LOCAL_PORT="$PORT"
exec "$VENV/bin/python" -I "$HERE/server.py"
