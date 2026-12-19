#!/bin/bash
# Start only the optional, local DSH adapter and the existing ForgeMind server.
set -eu
umask 077
cd "$(dirname "$0")/.."
if ! node -e 'const [major,minor] = process.versions.node.split(".").map(Number); process.exit(major > 24 || (major === 24 && minor >= 9) ? 0 : 1)' 2>/dev/null; then
  echo '请安装 Node.js 24.9+ 和 npm 后重试。' >&2
  exit 1
fi
if [ -z "${FORGEMIND_HOME:-}" ]; then
  if [ "$(uname -s)" = Darwin ]; then
    FORGEMIND_HOME="$HOME/Library/Application Support/ForgeMind/data"
  else
    FORGEMIND_HOME="$HOME/.forgemind"
  fi
fi
if [ -z "${FORGEMIND_DSH_CONFIG:-}" ]; then
  export FORGEMIND_DSH_DEMO="${FORGEMIND_DSH_DEMO:-1}"
fi
export FORGEMIND_HOME FORGEMIND_DSH_PORT="${FORGEMIND_DSH_PORT:-18791}"
if [ ! -x "${FORGEMIND_BIN:-dist/forgemind}" ]; then
  if [ -n "${FORGEMIND_BIN:-}" ]; then echo "找不到 FORGEMIND_BIN" >&2; exit 1; fi
  cargo build --release --locked
  FORGEMIND_BIN="${CARGO_TARGET_DIR:-target}/release/forgemind"
fi
if ! (cd dsh && node -e 'process.exit(require("./node_modules/@yuhangwu97/dsh-app-sdk/package.json").version === require("./package.json").dependencies["@yuhangwu97/dsh-app-sdk"] ? 0 : 1)' 2>/dev/null); then
  (cd dsh && npm ci --ignore-scripts --no-audit --no-fund)
fi
session="$(mktemp -d "${TMPDIR:-/tmp}/fm-dsh.XXXXXXXX")"
cleanup() {
  trap - EXIT INT TERM HUP
  if [ -n "${studio:-}" ]; then kill "$studio" 2>/dev/null || true; wait "$studio" 2>/dev/null || true; fi
  if [ -n "${bridge:-}" ]; then kill "$bridge" 2>/dev/null || true; wait "$bridge" 2>/dev/null || true; fi
  rm -f "$session/ready"
  rmdir "$session"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
FORGEMIND_DSH_TOKEN="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export FORGEMIND_DSH_TOKEN
FORGEMIND_DSH_READY="$session/ready" node dsh/server.mjs &
bridge=$!
for ((i=0; i<150; i++)); do
  if [ -f "$session/ready" ]; then break; fi
  kill -0 "$bridge" 2>/dev/null || { echo 'DSH 启动失败' >&2; exit 1; }
  sleep 0.1
done
[ -f "$session/ready" ] || { echo 'DSH 启动超时' >&2; exit 1; }
"${FORGEMIND_BIN:-dist/forgemind}" &
studio=$!
if [ "${FORGEMIND_DSH_OPEN:-0}" = 1 ] && [ "$(uname -s)" = Darwin ]; then
  url="http://127.0.0.1:${FORGEMIND_PORT:-18788}"
  for ((i=0; i<50; i++)); do
    kill -0 "$studio" 2>/dev/null || break
    if curl -fsS --noproxy '*' --max-time 1 "$url/health" 2>/dev/null | grep -q '"status":"ok"'; then
      open "$url/#dsh" || echo "请在浏览器中打开 $url/#dsh"
      break
    fi
    sleep .2
  done
fi
wait "$studio"
