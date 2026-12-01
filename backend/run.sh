#!/bin/sh
# Start everything: the backend, which serves the canvas and runs the models.
# Opens http://127.0.0.1:8000/ in your browser once it's up.
# Press Control+C here to stop everything (the model too).
cd "$(dirname "$0")"
(
  for i in $(seq 1 30); do
    if curl -s -o /dev/null http://127.0.0.1:8000/api/models; then
      open http://127.0.0.1:8000/
      exit 0
    fi
    sleep 1
  done
) &
exec uv run server.py
