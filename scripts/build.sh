#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")/.."
if [[ ! -d node_modules ]]; then
 npm ci --no-audit --no-fund --ignore-scripts
fi
npm test
manifest=src-tauri/Cargo.toml
cargo fmt --check --manifest-path "$manifest"
cargo test --locked --release --lib --manifest-path "$manifest" -- --nocapture
npm run app
cargo clippy --manifest-path "$manifest" --locked --all-targets --release -- -D warnings
bundle="${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/GitDesk.app"
codesign --force --sign - "$bundle"
codesign --verify --deep --strict "$bundle"
echo "$bundle"
