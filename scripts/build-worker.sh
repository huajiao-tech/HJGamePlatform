#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
python3 "$BILLIARDS_ROOT/scripts/generate-simulation-id.py" --check
mode=Release
suffix=worker
sanitize=OFF
if [[ "${1:-}" == '--sanitizers' ]]; then mode=Debug; suffix=worker-sanitizers; sanitize=ON
elif [[ $# -ne 0 ]]; then echo 'Usage: build-worker.sh [--sanitizers]' >&2; exit 1; fi
cmake -S "$BILLIARDS_ROOT/server/worker" -B "$BILLIARDS_ROOT/build/$suffix" -G Ninja \
  -DCMAKE_BUILD_TYPE="$mode" -DBILLIARDS_WORKER_SANITIZERS="$sanitize" \
  -DCMAKE_PREFIX_PATH="${WORKER_DEPENDENCY_PREFIX:-/opt/homebrew}"
cmake --build "$BILLIARDS_ROOT/build/$suffix" --parallel 4
ctest --test-dir "$BILLIARDS_ROOT/build/$suffix" --output-on-failure
