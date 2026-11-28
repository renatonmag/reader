#!/bin/sh
# Makes the model proxy's Unix socket look like http://127.0.0.1:8080 (the
# ANTHROPIC_BASE_URL Claude Code is given), then runs the runner.
set -e
if [ -S /run/agent/model.sock ]; then
  socat TCP-LISTEN:8080,bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/run/agent/model.sock 2>/dev/null &
  # socat binds at once; a moment for it before Claude Code's first request.
  sleep 0.2
fi
exec node /opt/agent/runner.mjs "$@"
