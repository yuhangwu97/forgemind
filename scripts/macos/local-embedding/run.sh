#!/bin/sh
set -eu
cd "$(dirname "$0")"
server="$PWD/../local-model/llama-b13171/llama-server"
model="$PWD/Qwen3-Embedding-0.6B-Q8_0.gguf"
if [ ! -x "$server" ] || [ ! -r "$model" ]; then
    echo "ForgeMind 需要本机 llama-server 和 Qwen3 Embedding 权重。" >&2
    exit 1
fi
exec /usr/bin/env -i HOME="$PWD" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
    "$server" --model "$model" --alias forge-embed \
    --host 127.0.0.1 --port 18790 --cors-origins localhost \
    --offline --no-agent --no-ui --no-slots --log-disable \
    --embedding --pooling last --embd-normalize 2 \
    --ctx-size 4096 --batch-size 4096 --ubatch-size 4096 \
    --parallel 1 --threads 4 --cache-ram 0 --no-cache-idle-slots --sleep-idle-seconds 600
