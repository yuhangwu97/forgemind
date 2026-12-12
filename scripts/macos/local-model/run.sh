#!/bin/sh
set -eu
cd "$(dirname "$0")"
# Isolate server configuration, in particular model paths, log settings, and tools.
exec /usr/bin/env -i HOME="$PWD" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  "$PWD/llama-b13171/llama-server" \
  --model "$PWD/Qwen3-0.6B-Q8_0.gguf" --alias qwen-local \
  --host 127.0.0.1 --port 18789 --cors-origins localhost \
  --offline --no-agent --no-ui --no-slots \
  --ctx-size 16384 --parallel 1 --threads 4 --cache-ram 0 --no-cache-idle-slots \
  --n-predict 1024 --temp 0 --sleep-idle-seconds 600 \
  --jinja --reasoning off
