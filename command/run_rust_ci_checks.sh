#!/usr/bin/env bash
set -euo pipefail

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root"

run_step() {
  local label=$1
  shift
  printf '\n== %s ==\n' "$label"
  "$@"
}

printf '\n== install the repository Rust toolchain ==\n'
if ! rustup show active-toolchain; then
  rustup toolchain install
fi
rustup component add rustfmt

run_step "format pyac/crates/pyac" cargo fmt --manifest-path pyac/crates/pyac/Cargo.toml -- --check
run_step "format pyac/crates/pyac-vliw-core" cargo fmt --manifest-path pyac/crates/pyac-vliw-core/Cargo.toml -- --check

run_step "test pyac/crates/pyac" cargo test --locked --manifest-path pyac/crates/pyac/Cargo.toml
run_step "test pyac/crates/pyac-vliw-core" cargo test --locked --manifest-path pyac/crates/pyac-vliw-core/Cargo.toml
