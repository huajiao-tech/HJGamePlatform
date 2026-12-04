#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

: "${GO_BUILD_IMAGE:?Set the digest-pinned Go 1.26.2 builder image}"
: "${MYSQL_SOURCE_IMAGE:?Set the digest-pinned MySQL 8.0 image}"

for image in "$GO_BUILD_IMAGE" "$MYSQL_SOURCE_IMAGE"; do
    if [[ ! "$image" =~ ^[^/]+/.+@sha256:[0-9a-f]{64}$ ]]; then
        echo 'Base images must use fully qualified names pinned by digest.' >&2
        exit 1
    fi
done

if [[ -e server/internal/auth/company_environment.go ]]; then
    echo 'Build the standalone images from an exported public source tree.' >&2
    exit 1
fi

if [[ ! -f dist/demo-web/web-releases.json ]]; then
    echo 'Build all three standalone Web releases before building the images.' >&2
    exit 1
fi

source demo/standalone/compose/worker-build-args.sh

revision="$(git rev-parse HEAD)"
platform="${DEMO_IMAGE_PLATFORM:-linux/amd64}"
app="${DEMO_APP_IMAGE:-game-platform-demo-app:0.4.2}"
worker="${DEMO_WORKER_IMAGE:-game-platform-demo-worker:0.4.2}"
mysql="${DEMO_MYSQL_IMAGE:-game-platform-demo-mysql:8.0}"
output="${1:-dist/demo-images-${platform//\//-}.tar}"

mkdir -p work
license_context="$(mktemp -d "$root/work/compose-license-context.XXXXXX")"
temporary=
trap 'rm -rf "$license_context"; if [[ -n "$temporary" ]]; then rm -f "$temporary"; fi' EXIT
python3 scripts/public_license_metadata.py standalone-app-image "$license_context/app"
python3 scripts/public_license_metadata.py worker-image "$license_context/worker"

docker buildx build --platform "$platform" --load --tag "$app" \
    --build-context "public_licenses=$license_context/app" \
    --build-arg "GO_BUILD_IMAGE=$GO_BUILD_IMAGE" --build-arg "DEMO_BUILD_SHA=$revision" \
    --file demo/standalone/compose/app.Dockerfile .
docker buildx build --platform "$platform" --load --tag "$worker" \
    --build-context "public_licenses=$license_context/worker" \
    "${worker_args[@]}" \
    --file demo/standalone/compose/worker.Dockerfile .
docker pull --platform "$platform" "$MYSQL_SOURCE_IMAGE"
docker tag "$MYSQL_SOURCE_IMAGE" "$mysql"

mkdir -p "$(dirname "$output")"
temporary="$(mktemp "${output}.XXXXXX")"
docker image save --output "$temporary" "$app" "$worker" "$mysql"
mv "$temporary" "$output"
printf 'Local standalone image archive: %s\n' "$output"
