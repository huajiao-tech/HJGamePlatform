#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
"$BILLIARDS_ROOT/scripts/build-worker.sh" "$@"
suffix=worker
if [[ "${1:-}" == '--sanitizers' ]]; then suffix=worker-sanitizers; fi
cd "$BILLIARDS_ROOT/server"
export BILLIARDS_WORKER_BINARY="$BILLIARDS_ROOT/build/$suffix/billiards_worker"
# Integration packages share a dedicated database and advance independent test clocks.
GOTOOLCHAIN=local go test -p 1 -race -count=1 -v ./...
GOTOOLCHAIN=local go vet ./...
