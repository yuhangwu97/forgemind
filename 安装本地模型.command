#!/bin/sh
# Optional first-time setup on Apple Silicon.
set -eu
cd "$(dirname "$0")"
echo "ForgeMind 将从 GitHub 和 Hugging Face 下载 llama.cpp、Qwen3 和 Qwen3 Embedding，约 1.3 GB。"
echo "存放在 ~/Library/Application Support/ForgeMind/，已有模型会先校验。"
printf '按回车开始安装，按 Control+C 取消。'
read -r answer
./scripts/setup-models-macos.sh
echo "安装成功。请先停止旧工作台，再双击「启动 ForgeMind.command」。"
