#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
python3 "$BILLIARDS_ROOT/scripts/generate-simulation-id.py" --check
python3 "$BILLIARDS_ROOT/scripts/test-simulation-identity.py"
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="$ROOT/build/core"
if [[ "${1:-}" == "--sanitizers" ]]; then
  BUILD_DIR="$ROOT/build/core-sanitizers"
  SANITIZERS=ON
else
  SANITIZERS=OFF
fi
cmake -S "$ROOT" -B "$BUILD_DIR" -G Ninja -DCMAKE_BUILD_TYPE=Debug -DBILLIARDS_SANITIZERS="$SANITIZERS"
cmake --build "$BUILD_DIR"
ctest --test-dir "$BUILD_DIR" --output-on-failure
