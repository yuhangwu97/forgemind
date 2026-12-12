#!/bin/sh
set -eu
export PATH="$HOME/.cargo/bin:$PATH"
exec cargo run --locked -- start
