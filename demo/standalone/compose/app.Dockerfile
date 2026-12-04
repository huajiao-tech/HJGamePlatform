ARG GO_BUILD_IMAGE=scratch
FROM scratch AS public_licenses
FROM ${GO_BUILD_IMAGE} AS build
ARG DEMO_BUILD_SHA
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
WORKDIR /src

RUN case "$(go version)" in 'go version go1.26.2 '*) ;; *) echo 'Go 1.26.2 is required' >&2; exit 1 ;; esac \
    && test "${#DEMO_BUILD_SHA}" = 40 \
    && case "$DEMO_BUILD_SHA" in *[!0-9a-f]*) exit 1 ;; esac

COPY server/go.mod server/go.sum ./server/
COPY demo/go.mod ./demo/go.mod
COPY demo/standalone/go.mod demo/standalone/go.sum ./demo/standalone/
RUN go -C server mod download && go -C demo/standalone mod download

COPY server/cmd/game-platform-server/ ./server/cmd/game-platform-server/
COPY server/gen/worker/ ./server/gen/worker/
COPY server/internal/ ./server/internal/

RUN if [ -e server/internal/auth/company_environment.go ] \
        || ! grep -Fxq 'const defaultGomokuTenant = "platform"' server/cmd/game-platform-server/deployment_defaults.go \
        || ! grep -Fxq 'const applicationEnvironmentKey = "BILLIARDS_APP_ENV"' server/cmd/game-platform-server/deployment_defaults.go; then \
        echo 'Build the standalone app from an exported public-source archive.' >&2; exit 1; \
    fi

COPY demo/cmd/web-release/ ./demo/cmd/web-release/
COPY demo/internal/demo/ ./demo/internal/demo/
COPY demo/standalone/ ./demo/standalone/
COPY demo/web/ ./demo/web/
COPY dist/demo-web/ ./dist/demo-web/

RUN go -C server build -mod=readonly -trimpath -buildvcs=false -o /out/bin/game-platform-server ./cmd/game-platform-server \
    && go -C demo/standalone build -mod=readonly -trimpath -buildvcs=false -o /out/bin/standalone-lobby . \
    && go -C demo/standalone build -mod=readonly -trimpath -buildvcs=false -o /out/bin/compose-demo ./cmd/compose-demo \
    && go -C demo run -mod=readonly ./cmd/web-release -verify -out /src/dist/demo-web

# Preserve the toolchain and dependency notices alongside the binaries.
RUN set -eu; \
    for source in "$(go env GOROOT)" "$(go env GOMODCACHE)"; do \
        destination="/out/notices/$(basename "$source")"; \
        mkdir -p "$destination"; \
        (cd "$source" && find . -type f \( -iname 'LICENSE*' -o -iname 'NOTICE*' -o -iname 'COPYING*' -o -iname 'COPYRIGHT*' -o -iname 'PATENTS*' \) \
            -exec sh -ec 'destination=$1; shift; for notice do target="$destination/${notice#./}"; mkdir -p "$(dirname "$target")"; cp "$notice" "$target"; done' sh "$destination" {} +); \
    done; \
    go version -m /out/bin/game-platform-server /out/bin/standalone-lobby /out/bin/compose-demo > /out/notices/go-build-info.txt

FROM scratch
ARG DEMO_BUILD_SHA
ENV DEMO_BUILD_SHA=${DEMO_BUILD_SHA}
WORKDIR /opt/demo
COPY --from=build /out/bin/ ./bin/
COPY --from=build /src/demo/standalone/application.example.json /src/demo/standalone/platform.example.yaml ./
COPY --from=build /src/dist/demo-web/ ./web/
COPY --from=build /out/notices/ /usr/share/doc/game-platform/dependencies/
COPY --from=public_licenses /licenses/ /usr/share/licenses/game-platform/
COPY third_party/ /usr/share/doc/game-platform/third_party/
ENTRYPOINT ["/opt/demo/bin/compose-demo"]
