#!/bin/bash
# A dedicated entry point for the inventory desk. The original launcher still
# starts the standalone workflow editor without Node.js.
set -eu
cd "$(dirname "$0")"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin"
export FORGEMIND_DSH_OPEN="${FORGEMIND_OPEN:-1}"
exec ./scripts/start-dsh.sh
