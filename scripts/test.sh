#!/bin/sh
set -eu
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --locked
cargo build --locked
for suite in smoke workflow tools connectors parameters team conversation automation designer approval_notify editing topology; do
  python3 -B "tests/$suite.py"
done
