#!/bin/sh
# Local macOS launcher. Keep this window open while using Studio.
set -eu
cd "$(dirname "$0")"
port="${FORGEMIND_PORT:-18788}"
url="http://127.0.0.1:$port"
model="$HOME/Library/Application Support/ForgeMind/local-model/run.sh"
studio_pid=
model_pid=
embedding="$HOME/Library/Application Support/ForgeMind/local-embedding/run.sh"
embed_pid=
finish() {
    if [ -n "$studio_pid" ]; then kill "$studio_pid" 2>/dev/null || true; wait "$studio_pid" 2>/dev/null || true; fi
    if [ -n "$embed_pid" ]; then kill "$embed_pid" 2>/dev/null || true; wait "$embed_pid" 2>/dev/null || true; fi
    if [ -n "$model_pid" ]; then kill "$model_pid" 2>/dev/null || true; wait "$model_pid" 2>/dev/null || true; fi
}
trap finish EXIT
trap 'exit 0' INT HUP TERM
ready() {
    curl -fsS --noproxy '*' --max-time 1 -H 'X-ForgeMind: 1' "$url/api/state" 2>/dev/null | grep -q '"flows":'
}
if [ -x "$embedding" ] && [ "${FORGEMIND_EMBED_PORT:-18790}" = 18790 ]; then
    export FORGEMIND_EMBED_PORT=18790
    if ! curl -fsS --noproxy '*' --max-time 2 http://127.0.0.1:18790/health >/dev/null 2>&1; then
        "$embedding" >/dev/null 2>&1 &
        embed_pid=$!
        tries=0
        until curl -fsS --noproxy '*' --max-time 1 http://127.0.0.1:18790/health >/dev/null 2>&1; do
            if ! kill -0 "$embed_pid" 2>/dev/null || [ "$tries" -ge 60 ]; then
                echo "向量服务尚未就绪，可先用关键词检索。"
                break
            fi
            tries=$((tries+1))
            sleep .2
        done
    fi
fi
if ! ready; then
    if [ ! -x ./dist/forgemind ]; then
        export PATH="$HOME/.cargo/bin:$PATH"
        cargo build --release --locked
        mkdir -p dist
        install -m 755 target/release/forgemind dist/forgemind
    fi
    ./dist/forgemind start &
    studio_pid=$!
    tries=0
    until ready; do
        if ! kill -0 "$studio_pid" 2>/dev/null || [ "$tries" -ge 50 ]; then
            echo "工作台启动失败，请检查端口 $port" >&2
            exit 1
        fi
        tries=$((tries+1))
        sleep .2
    done
fi
if [ -x "$model" ] && [ "${FORGEMIND_LOCAL_MODEL:-1}" = 1 ] && ! curl -fsS --noproxy '*' --max-time 2 http://127.0.0.1:18789/health >/dev/null 2>&1; then
    "$model" >/dev/null 2>&1 &
    model_pid=$!
    tries=0
    until curl -fsS --noproxy '*' --max-time 1 http://127.0.0.1:18789/health >/dev/null 2>&1; do
        if ! kill -0 "$model_pid" 2>/dev/null || [ "$tries" -ge 50 ]; then
            echo "本地模型尚未就绪，请在模型服务页测试连接。"
            break
        fi
        tries=$((tries+1))
        sleep .2
    done
fi
echo "ForgeMind Studio  $url"
if [ "${FORGEMIND_OPEN:-1}" = 1 ]; then open "$url"; fi
if [ -n "$studio_pid$model_pid$embed_pid" ]; then
    echo "保持本窗口运行，按 Control+C 停止本窗口启动的服务。"
    if [ -n "$studio_pid" ]; then wait "$studio_pid"; elif [ -n "$model_pid" ]; then wait "$model_pid"; else wait "$embed_pid"; fi
fi
