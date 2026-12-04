ARG GO_BUILD_IMAGE=scratch
ARG GO_RUNTIME_IMAGE=scratch
FROM scratch AS public_licenses
FROM ${GO_BUILD_IMAGE} AS build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
WORKDIR /src/server

RUN case "$(go version)" in 'go version go1.26.2 '*) ;; *) echo 'Go 1.26.2 is required' >&2; exit 1 ;; esac
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/cmd/game-platform-server/ ./cmd/game-platform-server/
COPY server/gen/worker/ ./gen/worker/
COPY server/internal/ ./internal/
RUN test ! -e internal/auth/company_environment.go \
    && grep -Fxq 'const applicationEnvironmentKey = "BILLIARDS_APP_ENV"' cmd/game-platform-server/deployment_defaults.go \
    || { echo 'Build the platform from the exported public source.' >&2; exit 1; }
RUN go build -mod=readonly -trimpath -buildvcs=false -o /out/game-platform-server ./cmd/game-platform-server

RUN set -eu; \
    for source in "$(go env GOROOT)" "$(go env GOMODCACHE)"; do \
        destination="/out/notices/$(basename "$source")"; \
        mkdir -p "$destination"; \
        (cd "$source" && find . -type f \( -iname 'LICENSE*' -o -iname 'NOTICE*' -o -iname 'COPYING*' -o -iname 'COPYRIGHT*' -o -iname 'PATENTS*' \) \
            -exec sh -ec 'destination=$1; shift; for notice do target="$destination/${notice#./}"; mkdir -p "$(dirname "$target")"; cp "$notice" "$target"; done' sh "$destination" {} +); \
    done; \
    go version -m /out/game-platform-server > /out/notices/go-build-info.txt

FROM ${GO_RUNTIME_IMAGE}
ARG BUILD_SHA
RUN apk add --no-cache ca-certificates && command -v wget >/dev/null
LABEL org.opencontainers.image.revision=${BUILD_SHA}
COPY --from=build /out/game-platform-server /usr/local/bin/game-platform-server
COPY --from=build /out/notices/ /usr/share/doc/game-platform/dependencies/
COPY --from=public_licenses /licenses/ /usr/share/licenses/game-platform/
COPY third_party/ /usr/share/doc/game-platform/third_party/
EXPOSE 8788
ENTRYPOINT ["/usr/local/bin/game-platform-server"]
