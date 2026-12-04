#!/usr/bin/env bash
# Sourced by both public image builders. The Dockerfile defaults to building
# the locked Worker toolchain from a caller-supplied Alpine base.
if [[ -n "${WORKER_BUILD_IMAGE:-}" || -n "${WORKER_RUNTIME_IMAGE:-}" ]]; then
    : "${WORKER_BUILD_IMAGE:?Set both prebuilt Worker images}"
    : "${WORKER_RUNTIME_IMAGE:?Set both prebuilt Worker images}"
    worker_images=("$WORKER_BUILD_IMAGE" "$WORKER_RUNTIME_IMAGE")
    worker_args=(--build-arg "WORKER_BUILD_IMAGE=$WORKER_BUILD_IMAGE"
                 --build-arg "WORKER_RUNTIME_IMAGE=$WORKER_RUNTIME_IMAGE")
else
    : "${WORKER_BASE_IMAGE:?Set WORKER_BASE_IMAGE to a digest-pinned Alpine 3.21 base}"
    worker_images=("$WORKER_BASE_IMAGE")
    worker_args=(--build-arg "WORKER_BASE_IMAGE=$WORKER_BASE_IMAGE"
                 --build-arg "WORKER_BUILD_JOBS=${WORKER_BUILD_JOBS:-2}")
fi
for image in "${worker_images[@]}"; do
    if [[ ! "$image" =~ ^[^/]+/.+@sha256:[0-9a-f]{64}$ ]]; then
        echo 'Worker images must use fully qualified names pinned by digest.' >&2
        exit 1
    fi
done
