#!/usr/bin/env bash
# Builds the contract wasm, then runs the workspace tests.
# The account-factory tests import the built smart-account wasm, so the wasm
# build must run first. SDK 28 also refuses a plain `cargo build` for wasm and
# requires `stellar contract build` (stellar-cli 25.2.0 or newer).
set -euo pipefail
cd "$(dirname "$0")/.."
stellar contract build
cargo test --workspace "$@"
