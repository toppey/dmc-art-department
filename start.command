#!/bin/bash
cd "$(dirname "$0")"
if [ -x /opt/homebrew/bin/python3 ]; then
  PYTHON_BIN="/opt/homebrew/bin/python3"
else
  PYTHON_BIN="python3"
fi
echo "Starting Art Department Studio Manager..."
"$PYTHON_BIN" server.py
