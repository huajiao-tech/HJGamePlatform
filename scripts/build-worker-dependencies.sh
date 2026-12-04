#!/usr/bin/env bash
set -euo pipefail
jobs="${BUILD_JOBS:-2}"
prefix=/opt/worker
mkdir -p /src/dependencies
lock() { python3 -c 'import json,sys; print(json.load(open("/src/toolchain.lock.json"))["worker"][sys.argv[1]])' "$1"; }
build_install() {
  cmake -S "$1" -B "$1/build" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_CXX_STANDARD=17 -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_PREFIX_PATH="$prefix" \
    -DBUILD_SHARED_LIBS=OFF "${@:2}"
  cmake --build "$1/build" --parallel "$jobs"
  cmake --install "$1/build"
}
fetch_archive() {
  local name="$1" url="$2" checksum="$3"
  curl --fail --location --retry 3 "$url" -o "/src/dependencies/$name.tar.gz"
  printf '%s  %s\n' "$checksum" "/src/dependencies/$name.tar.gz" | sha256sum -c -
  mkdir -p "/src/dependencies/$name"
  tar -xzf "/src/dependencies/$name.tar.gz" -C "/src/dependencies/$name" --strip-components=1
}
fetch_archive abseil "https://github.com/abseil/abseil-cpp/archive/refs/tags/$(lock abseil).tar.gz" \
  f7e05179df39c45434cad433f5783840bb3788ef322976f9138bc6b72b3a107d
build_install /src/dependencies/abseil -DABSL_ENABLE_INSTALL=ON -DABSL_PROPAGATE_CXX_STD=ON -DABSL_BUILD_TESTING=OFF
fetch_archive protobuf "https://github.com/protocolbuffers/protobuf/releases/download/v$(lock protoc)/protobuf-$(lock protoc).tar.gz" \
  dc74fa582f559cbd31614ddfefb4868f43c919d7184bde514bb47f90c6025eb8
build_install /src/dependencies/protobuf -Dprotobuf_BUILD_TESTS=OFF -Dprotobuf_BUILD_SHARED_LIBS=OFF \
  -Dprotobuf_BUILD_PROTOC_BINARIES=OFF -Dprotobuf_BUILD_LIBPROTOC=OFF \
  -Dprotobuf_LOCAL_DEPENDENCIES_ONLY=ON -Dprotobuf_FORCE_FETCH_DEPENDENCIES=OFF -Dprotobuf_WITH_ZLIB=OFF
git init /src/dependencies/grpc
git -C /src/dependencies/grpc remote add origin https://github.com/grpc/grpc.git
git -C /src/dependencies/grpc fetch --depth=1 origin "$(lock grpcSourceRevision)"
git -C /src/dependencies/grpc checkout --detach FETCH_HEAD
test "$(git -C /src/dependencies/grpc rev-parse HEAD)" = "$(lock grpcSourceRevision)"
git -C /src/dependencies/grpc submodule update --init --depth=1 \
  third_party/cares/cares third_party/re2 third_party/boringssl-with-bazel third_party/zlib
build_install /src/dependencies/grpc -DgRPC_BUILD_TESTS=OFF -DgRPC_INSTALL=ON \
  -DgRPC_BUILD_CODEGEN=OFF -DgRPC_ABSL_PROVIDER=package -DgRPC_PROTOBUF_PROVIDER=package \
  -DRE2_BUILD_TESTING=OFF
