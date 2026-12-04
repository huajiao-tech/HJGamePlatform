ARG WORKER_BASE_IMAGE=scratch
ARG WORKER_BUILD_IMAGE=source-toolchain
ARG WORKER_RUNTIME_IMAGE=source-runtime
FROM scratch AS public_licenses

FROM ${WORKER_BASE_IMAGE} AS source-toolchain
ARG WORKER_BUILD_JOBS=2
RUN apk add --no-cache bash build-base linux-headers cmake cmd:ninja git curl ca-certificates python3 openssl binutils
ENV PATH="/usr/lib/ninja-build/bin:${PATH}"
COPY toolchain.lock.json /src/toolchain.lock.json
COPY scripts/build-worker-dependencies.sh /src/build-worker-dependencies.sh
RUN BUILD_JOBS="$WORKER_BUILD_JOBS" bash /src/build-worker-dependencies.sh

FROM ${WORKER_BASE_IMAGE} AS source-runtime
RUN apk add --no-cache ca-certificates libstdc++

FROM ${WORKER_BUILD_IMAGE} AS build
WORKDIR /src/billiards

COPY core/ ./core/
COPY server/worker/ ./server/worker/
COPY server/gen/cpp/ ./server/gen/cpp/
COPY server/internal/simulation/identity.go ./server/internal/simulation/identity.go
COPY game/assets/scripts/SimulationIdentity.ts ./game/assets/scripts/SimulationIdentity.ts
COPY scripts/generate-simulation-id.py ./scripts/generate-simulation-id.py

RUN grep -Fxq 'inline constexpr const char *environmentKey = "BILLIARDS_APP_ENV";' server/worker/deployment_environment.hpp \
    || { echo 'Build the standalone Worker from an exported public-source archive.' >&2; exit 1; }

# Match the existing Worker toolchain correction for gRPC 1.83.1 with codegen
# disabled. Keep the normal gRPCTargets include and skip only absent plugins.
RUN set -eu; \
    grpc_dir=/opt/worker/lib/cmake/grpc; \
    if [ ! -e "$grpc_dir/gRPCPluginTargets.cmake" ]; then \
        grep -Fxq 'gRPC_BUILD_CODEGEN:BOOL=OFF' /src/dependencies/grpc/build/CMakeCache.txt \
            || { echo 'Missing gRPC plugin targets require a codegen-off toolchain.' >&2; exit 1; }; \
        config="$grpc_dir/gRPCConfig.cmake"; \
        runtime='include(${CMAKE_CURRENT_LIST_DIR}/gRPCTargets.cmake)'; \
        original='if(NOT CMAKE_CROSSCOMPILING)'; \
        guarded='if(NOT CMAKE_CROSSCOMPILING AND EXISTS "${CMAKE_CURRENT_LIST_DIR}/gRPCPluginTargets.cmake")'; \
        plugins='  include(${CMAKE_CURRENT_LIST_DIR}/gRPCPluginTargets.cmake)'; \
        case "$(tail -n 4 "$config")" in \
            "$(printf '%s\n' "$runtime" "$original" "$plugins" 'endif()')") \
                test "$(grep -Fxc "$original" "$config")" -eq 1; \
                sed 's|^if(NOT CMAKE_CROSSCOMPILING)$|if(NOT CMAKE_CROSSCOMPILING AND EXISTS "${CMAKE_CURRENT_LIST_DIR}/gRPCPluginTargets.cmake")|' \
                    "$config" > "$config.tmp"; \
                mv "$config.tmp" "$config" ;; \
            "$(printf '%s\n' "$runtime" "$guarded" "$plugins" 'endif()')") ;; \
            *) echo 'Unexpected gRPC package template for the codegen-off correction.' >&2; exit 1 ;; \
        esac; \
    fi

RUN cmake -S server/worker -B build/worker -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH=/opt/worker \
    && cmake --build build/worker --target billiards_worker --parallel 2

# Copy notices from the pinned dependency sources in the toolchain image.
RUN set -eu; \
    for component in abseil protobuf grpc; do \
        destination="/out/notices/$component"; \
        (cd "/src/dependencies/$component" && find . -type d \( -name .git -o -name build \) -prune -o \
            -type f \( -iname 'LICENSE*' -o -iname 'NOTICE*' -o -iname 'COPYING*' -o -iname 'COPYRIGHT*' -o -iname 'PATENTS*' \) \
            -exec sh -ec 'destination=$1; shift; for notice do target="$destination/${notice#./}"; mkdir -p "$(dirname "$target")"; cp "$notice" "$target"; done' sh "$destination" {} +); \
        test -d "$destination"; \
    done

FROM ${WORKER_RUNTIME_IMAGE} AS worker
COPY --from=build /src/billiards/build/worker/billiards_worker /usr/local/bin/billiards_worker
COPY --from=build /out/notices/ /usr/share/doc/billiards/dependencies/
COPY --from=public_licenses /licenses/ /usr/share/licenses/game-platform/
COPY third_party/ /usr/share/doc/billiards/third_party/
RUN ldd /usr/local/bin/billiards_worker > /tmp/worker-ldd 2>&1 \
    && ! grep -E 'not found|Error loading shared library' /tmp/worker-ldd \
    && rm /tmp/worker-ldd
ENTRYPOINT ["/usr/local/bin/billiards_worker"]
CMD ["0.0.0.0:50051"]
