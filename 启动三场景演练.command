#!/bin/bash
# Dedicated local service and workspace. No changes to the user's regular Studio.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
root="$HOME/Library/Application Support/ForgeMind/scenario-preview"
studio=http://127.0.0.1:18900
service=http://127.0.0.1:18904
dispatch=http://127.0.0.1:18908
if lsof -nPw -iTCP:18900 -iTCP:18904 -iTCP:18908 -sTCP:LISTEN >/dev/null; then
  if curl -fsS --noproxy '*' --max-time 2 -H 'X-ForgeMind: 1' "$studio/api/scenarios" 2>/dev/null | grep -q '"sandbox":\["' &&
     curl -fsS --noproxy '*' --max-time 2 "$dispatch/health" 2>/dev/null | grep -q 'operations-desk' &&
     curl -fsS --noproxy '*' --max-time 2 "$service/health" 2>/dev/null | grep -q 'department-services'; then
    echo "本机演练已启动 $studio/#market"
    if [ "${FORGEMIND_OPEN:-1}" = 1 ]; then open "$studio/#market"; fi
    exit 0
  fi
  echo "端口 18900、18904 或 18908 已占用。请先核对正在运行的服务。"
  exit 1
fi
node_bin=""
for candidate in "$(command -v node || true)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/v*/bin/node; do
  if [ -x "$candidate" ] && "$candidate" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>24||a===24&&b>=9?0:1)' 2>/dev/null; then
    node_bin="$candidate"
    break
  fi
done
if [ -z "$node_bin" ]; then
  echo "请先安装 Node.js 24.9 或更新版本，用于运行独立演练台账。"
  exit 1
fi
bin="$PWD/dist/forgemind"
if [ ! -x "$bin" ]; then
  if [ -f Cargo.toml ] && command -v cargo >/dev/null; then
    cargo build --release --locked
    bin="${CARGO_TARGET_DIR:-$PWD/target}/release/forgemind"
  else
    echo "请使用含有 dist/forgemind 的 Apple 芯片 Mac 发行包。"
    exit 1
  fi
fi
mkdir -p "$root"
desk=""
queue=""
work=""
cleanup(){
  trap - EXIT INT HUP TERM
  if [ -n "$work" ]; then kill "$work" 2>/dev/null || true; wait "$work" 2>/dev/null || true; fi
  if [ -n "$queue" ]; then kill "$queue" 2>/dev/null || true; wait "$queue" 2>/dev/null || true; fi
  if [ -n "$desk" ]; then kill "$desk" 2>/dev/null || true; wait "$desk" 2>/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT HUP TERM
env -i HOME="$HOME" PATH="$PATH" DEPARTMENT_PORT=18904 "$node_bin" "$PWD/examples/department-services.mjs" "$root/ledgers" &
desk=$!
ready(){
  for ((i=0;i<80;i++)); do
    if ! kill -0 "$1" 2>/dev/null; then return 1; fi
    if lsof -nPw -a -p "$1" -iTCP:"$2" -sTCP:LISTEN >/dev/null && curl -fsS --max-time 1 --noproxy '*' "http://127.0.0.1:$2/health" >/dev/null 2>&1; then return 0; fi
    sleep .25
  done
  echo "启动超时，请核对上面的原因。"
  return 1
}
ready "$desk" 18904
env -i HOME="$HOME" PATH="$PATH" OPERATIONS_PORT=18908 "$node_bin" "$PWD/examples/operations-desk.mjs" "$root/assignments" &
queue=$!
ready "$queue" 18908
env -i HOME="$HOME" PATH="$PATH" FORGEMIND_HOME="$root/studio" FORGEMIND_PORT=18900 FORGEMIND_BIND=127.0.0.1 DEPARTMENT_PORT=18904 FORGEMIND_DEPARTMENT_KEY_FILE="$root/ledgers/key" OPERATIONS_PORT=18908 FORGEMIND_OPERATIONS_KEY_FILE="$root/assignments/key" "$bin" start &
work=$!
ready "$work" 18900
echo "主管工作台 $studio/#market"
echo "可从客户服务、费用报销、员工入职中任选一个。个人演练可自行分级审批。"
echo "本机演练只更新专用台账和任务系统，不发消息、不付款、不开通真实账号。"
echo "办理记录保存在 $root 。关闭窗口停止演练，下次启动可继续。"
if [ "${FORGEMIND_OPEN:-1}" = 1 ]; then open "$studio/#market"; fi
wait "$work"
