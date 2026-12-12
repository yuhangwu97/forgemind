#!/bin/sh
set -eu
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --locked
cargo build --locked
python3 -B tests/smoke.py
python3 -B tests/workflow.py
python3 -B tests/tools.py
exec python3 -B tests/connectors.py
