#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

: "${GO_BUILD_IMAGE:?Set the versioned Go 1.26.2 Alpine builder image}"
: "${GO_RUNTIME_IMAGE:?Set the versioned Alpine runtime image}"

if [[ -e server/internal/auth/company_environment.go ]]; then
    echo 'Build the production images from an exported public source tree.' >&2
    exit 1
fi

source demo/standalone/compose/worker-build-args.sh

revision="$(git rev-parse HEAD)"
target="${IMAGE_PLATFORM:-linux/amd64}"
platform="${PLATFORM_IMAGE:-game-platform-server:0.4.2}"
worker="${WORKER_IMAGE:-game-platform-billiards-worker:0.4.2}"
archive="${1:-dist/game-platform-production-${target//\//-}.tar}"

mkdir -p work
license_context="$(mktemp -d "$root/work/compose-license-context.XXXXXX")"
temporary=
trap 'rm -rf "$license_context"; if [[ -n "$temporary" ]]; then rm -f "$temporary"; fi' EXIT
python3 scripts/public_license_metadata.py platform-image "$license_context/platform"
python3 scripts/public_license_metadata.py worker-image "$license_context/worker"

docker buildx build --platform "$target" --load --tag "$platform" \
    --build-context "public_licenses=$license_context/platform" \
    --build-arg "GO_BUILD_IMAGE=$GO_BUILD_IMAGE" --build-arg "GO_RUNTIME_IMAGE=$GO_RUNTIME_IMAGE" \
    --build-arg "BUILD_SHA=$revision" --file server/deploy/compose/platform.Dockerfile .
docker buildx build --platform "$target" --load --tag "$worker" \
    --build-context "public_licenses=$license_context/worker" \
    "${worker_args[@]}" \
    --file demo/standalone/compose/worker.Dockerfile .

mkdir -p "$(dirname "$archive")"
temporary="$(mktemp "${archive}.XXXXXX")"
docker image save --output "$temporary" "$platform" "$worker"
mv "$temporary" "$archive"
printf 'Local production image archive: %s\nBILLIARDS_BUILD_SHA=%s\n' "$archive" "$revision"
