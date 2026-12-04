#!/usr/bin/env bash
set -euo pipefail
BILLIARDS_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$BILLIARDS_ROOT"
export PATH="$BILLIARDS_ROOT/work/tools/bin:$PATH"
[[ "$(protoc --version)" == 'libprotoc 36.1' ]] || { echo 'Requires protoc 36.1 (toolchain.lock.json)' >&2; exit 1; }
[[ "$(protoc-gen-go --version)" == 'protoc-gen-go v1.36.10' ]] || { echo 'Requires protoc-gen-go v1.36.10' >&2; exit 1; }
[[ "$(protoc-gen-go-grpc --version)" == 'protoc-gen-go-grpc 1.5.1' ]] || { echo 'Requires protoc-gen-go-grpc 1.5.1' >&2; exit 1; }
mkdir -p server/gen/watermelon/v1
protoc --proto_path=server/proto --go_out=server/gen/watermelon/v1 --go_opt=paths=source_relative \
  --go-grpc_out=server/gen/watermelon/v1 --go-grpc_opt=paths=source_relative server/proto/watermelon_worker.proto
if [[ "${1:-}" == --watermelon-only ]]; then exit 0; fi
[[ $# == 0 ]] || { echo 'Usage: generate-worker-proto.sh [--watermelon-only]' >&2; exit 1; }
command -v grpc_cpp_plugin >/dev/null
mkdir -p server/gen/cpp server/gen/worker/v1
protoc --proto_path=server/proto --cpp_out=server/gen/cpp \
  --grpc_out=server/gen/cpp --plugin=protoc-gen-grpc="$(command -v grpc_cpp_plugin)" server/proto/worker.proto
protoc --proto_path=server/proto --go_out=server/gen/worker/v1 --go_opt=paths=source_relative \
  --go-grpc_out=server/gen/worker/v1 --go-grpc_opt=paths=source_relative server/proto/worker.proto
