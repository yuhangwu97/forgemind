#!/bin/bash
# Install optional local models without starting services or changing system settings.
set -euo pipefail
umask 077
export LC_ALL=C
die() { printf '%s\n' "$*" >&2; exit 1; }
check=0
if [[ ${1:-} == --check ]]; then check=1; shift; fi
if [[ $# -gt 1 || ${1:-} == -* ]]; then
    echo "Usage: $0 [--check] [install-directory]"
    exit 2
fi
[[ $(uname -sm) == 'Darwin arm64' ]] || die '请在 Apple Silicon Mac 上运行。'
templates="$(cd "$(dirname "$0")/macos" && pwd)"
root=${1:-"$HOME/Library/Application Support/ForgeMind"}
if (( !check )); then mkdir -p -- "$root"; fi
cd -- "$root" || die "安装目录不存在 $root"
work=
cleanup() { if [[ -n $work ]]; then find "$work" -depth -delete; fi; }
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
if (( !check )); then work=$(mktemp -d "$PWD/.setup-models.XXXXXXXX"); fi

verify() {
    [[ ! -L $1 && -f $1 ]] || die "文件不存在或不是普通文件 $1"
    local sum
    sum=$(shasum -a 256 < "$1")
    [[ ${sum%% *} == "$2" ]] || die "SHA-256 不匹配，请检查文件 $1"
    echo "校验成功 $1"
}
fetch() {
    local dest=$1 sha=$2 url=$3
    if [[ -e $dest || -L $dest ]] || (( check )); then
        verify "$dest" "$sha"
        return
    fi
    echo "下载 ${dest##*/}"
    curl -q -fSL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 \
        -o "$work/partial" "$url"
    verify "$work/partial" "$sha"
    ln "$work/partial" "$dest"
    unlink "$work/partial"
}
# Validate installed dependencies without needing the original release archive.
verify_runtime() {
    local sum
    [[ -x $1/llama-server ]] || die "缺少可执行文件 $1/llama-server"
    sum=$(cd "$1" && shasum -a 256 LICENSE llama-server *.dylib | shasum -a 256)
    [[ ${sum%% *} == 9c86773c03482230434665bd1bfc9ae468a7e783ee614e477dec88c5f4168e8a ]] \
        || die "运行库与 b13171 不一致，保留现有文件 $1"
    echo '校验成功 llama-server b13171'
}

for dir in local-model local-embedding; do
    [[ ! -L $dir ]] || die "请使用真实目录 $dir"
    if (( !check )); then mkdir -p "$dir"; fi
done
runtime=local-model/llama-b13171
[[ ! -L $runtime ]] || die "请使用真实目录 $runtime"
if [[ ! -e $runtime ]] && (( !check )); then
    fetch "$work/llama.tar.gz" 2aabc6be47f7287c30c734c6af2118a765b8e1db17bde84af3a34c134561d84b \
        https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-macos-arm64.tar.gz
    tar -xzf "$work/llama.tar.gz" -C "$work"
    mkdir "$work/server"
    cp -P "$work"/llama-b13171/{LICENSE,llama-server,libllama-server-impl.dylib,libllama.*.dylib,libllama.dylib,libllama-common*.dylib,libggml*.dylib,libmtmd*.dylib} "$work/server/"
    verify_runtime "$work/server"
    mv -n "$work/server" "$runtime"
fi
verify_runtime "$runtime"
fetch local-model/Qwen3-0.6B-Q8_0.gguf 9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031 \
    https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/resolve/23749fefcc72300e3a2ad315e1317431b06b590a/Qwen3-0.6B-Q8_0.gguf
fetch local-embedding/Qwen3-Embedding-0.6B-Q8_0.gguf 06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439 \
    https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/370f27d7550e0def9b39c1f16d3fbaa13aa67728/Qwen3-Embedding-0.6B-Q8_0.gguf
for file in {local-model,local-embedding}/{run.sh,SOURCES.md}; do
    if [[ ! -e $file && ! -L $file ]] && (( !check )); then
        cp -n "$templates/$file" "$file"
    fi
    [[ -f $file && ! -L $file ]] || die "缺少普通文件 $file"
    if ! cmp -s "$templates/$file" "$file"; then echo "保留已有的自定义文件 $file"; fi
done
[[ -x local-model/run.sh && -x local-embedding/run.sh ]] || die '请检查已有 run.sh 的可执行权限。'
echo "本地模型文件已就绪 $PWD"
