# Dependency provenance

| Component | Version/source | Use/license |
|---|---|---|
| tailuge/billiards | [`c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2`](https://github.com/tailuge/billiards/tree/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2) | Adapted physics in `core/src/pose_physics.cpp`. [GPLv3](../LICENSES/GPL-3.0-only.txt), [attribution](../NOTICE), and [distribution scope](../LICENSE-SCOPE.md#桌球物理内核). |
| three.js | [r158](https://github.com/mrdoob/three.js/blob/r158/src/math/Vector3.js#L250-L269) | Vector quaternion rotation in the same core. [Original MIT notice](licenses/three-r158-MIT.txt). |
| Cocos Creator | 3.8.8 official archive; URL + observed SHA-256 in toolchain lock | Local authoring/build tool; not committed/distributed |
| Cocos engine | bundled revision `411f98df047c25902f93440d4b22925c2fb65461` | Scene template + embedded native runtime; [MIT notice](licenses/cocos-engine-MIT.txt) and [Tremolo BSD-3-Clause notice](licenses/cocos-external/sources/tremolo/NOTICE) |
| SocketRocket | Creator 3.8.8 external sources, individual hashes in `ios/sdk/Dynamic/engine-inputs.json` | iOS Core WebSocket backend. [BSD license](licenses/ios/socketrocket/LICENSE), [Square and Facebook attribution](licenses/ios/socketrocket/NOTICE.txt), and [upstream PATENTS](../LICENSES/LicenseRef-SocketRocket-Patent-Grant.txt). |
| WebP | iOS device rebuild from WebP 0.2.1 and the pinned Cocos arm64 simulator archive | [Device COPYING](licenses/ios/webp/COPYING), [device PATENTS](../LICENSES/LicenseRef-WebP-Patent-Grant.txt), and [Cocos simulator copyright and patent text](licenses/ios/webp/simulator-LICENSE.txt). |
| Android Core bundled Java | Game SDK, APK Expansion Zip Library, Cocos OkHttp 3.12.14 snapshot, Okio 1.15.0 | [Source provenance and copyrights](licenses/android/NOTICE.txt), [Android Game SDK terms](licenses/android/android-gamesdk-APACHE-2.0.txt), [Apache-2.0](../LICENSES/Apache-2.0.txt), and [Public Suffix List MPL-2.0](../LICENSES/MPL-2.0.txt). |
| Gradle | 8.11.1; distribution verified against publisher SHA-256 | Build tool/wrapper; original distribution [LICENSE](licenses/LICENSE-Gradle-Distribution.txt) and [NOTICE](licenses/LICENSE-Gradle-Distribution-NOTICE.txt) |
| Android SDK/NDK | command line tools 19.0, API/build tools 35, NDK r28 | Local build dependencies under their supplied licenses |
| libc++ | NDK 28.0.13004108 | Shared runtime packaged in foundation AAR; original [NDK toolchain notice](../android/sdk/licenses/LICENSE-Android-NDK-Toolchain.txt) accompanies the artifact |
| Intel TBB | 2020.2, upstream `60b7d0a78f8910976678ba63a19fdaee22c0ef65` | arm64 iOS simulator rebuild at minimum OS 15.0; Apache-2.0 license copied from pinned source into each iOS distribution |
| Amazon Corretto | 17.0.20.10.1, official AWS archive | Local build tool, not shipped with APK/AAR |
| WASI SDK | 27.0, pinned WebAssembly toolchain | Builds the shared billiards C++ core for compatible clients. The source ZIP contains the build recipe. [WASI SDK license](https://github.com/WebAssembly/wasi-sdk/blob/wasi-sdk-27/LICENSE) |

Gradle's primary distribution redirected to an unreachable GitHub endpoint on
this machine. The same ZIP was fetched from Tencent's Gradle mirror and verified
against the publisher SHA-256. Creator/JDK `ObservedSha256` fields are local
provenance checksums, not claimed publisher signatures.

The probe scene derives from the engine's empty 2D scene template; table/ball
drawing code is original. A full runtime SBOM and Creator SDK redistribution terms review
remain M5/commercial-delivery prerequisites. This is not a completed license audit.

Embedded preview now bundles the Creator-provided game-sdk, OkHttp 3.12.14,
Okio 1.15.0 and expansion-zipfile JARs inside the runtime AAR. Their observed
source JAR hashes are recorded in runtime-jars.json, before namespace isolation
or AGP packaging. The game-sdk and expansion-zipfile classes use SDK-private
packages in the embedded build. The [Android Core notices](licenses/android/NOTICE.txt) record the upstream terms and attributions for the same pinned JARs. Native binaries are built from the pinned bundled engine.
Creator-specific notices for the selected Java and native adapter copies are
recorded in [the license scope](../LICENSE-SCOPE.md#creator-专用片段及其制品范围).
SDK art is original
procedural drawing informed by the supplied screenshot, without copying avatars.

Billiards ships 17 project-generated effects and one original 16-second music
loop. `scripts/generate-sounds.py` defines the waveforms and score from scratch.
FFmpeg with libmp3lame is used to encode the loop at authoring time. Runtime
hashes are in `assets/audio/manifest.json`, and the Cocos resources have matching
bytes and stable AudioClip UUIDs.

The internal C++ Worker uses gRPC 1.83.1 (Apache-2.0) and Protobuf 36.1
(BSD-3-Clause), with Homebrew dependencies Abseil 20260817.0 (Apache-2.0),
c-ares 1.34.8 (MIT) and RE2 2025-11-05 revision 2 (BSD-3-Clause).
Go gRPC 1.76.0 is Apache-2.0; Go Protobuf 1.36.10 and golang.org/x modules
use BSD-style licenses. Exact Go dependency checksums are in server/go.sum.
Generator versions and the C++ source revision are in toolchain.lock.json.
The Homebrew installation log is work/worker-grpc-install.log. Go dependencies
were fetched via goproxy.cn after the default proxy timed out; normal Go checksum
verification was retained. These server dependencies are not included in the
current Android/H5 preview packages. Worker redistribution/container SBOM remains
required before server release.

The RPC schemas in [`server/proto/`](../server/proto/) are project source under
LGPL-2.1-only. The Go message stubs retain the BSD-3-Clause terms and attribution
of the [Protobuf Go v1.36.10 template](https://github.com/protocolbuffers/protobuf-go/blob/v1.36.10/cmd/protoc-gen-go/internal_gengo/main.go).
The gRPC service stubs retain Apache-2.0 and their original attribution from the
[Go gRPC v1.5.1 template](https://github.com/grpc/grpc-go/blob/cmd/protoc-gen-go-grpc/v1.5.1/cmd/protoc-gen-go-grpc/grpc.go)
and the [pinned C++ gRPC template](https://github.com/grpc/grpc/blob/aae267021b1ac256f8b9038d0ef528c3798cc137/src/compiler/cpp_generator.cc).
See [BSD-3-Clause](../LICENSES/BSD-3-Clause.txt),
[Apache-2.0](../LICENSES/Apache-2.0.txt), and the file-level declarations in
[REUSE.toml](../REUSE.toml).

Room persistence adds go-sql-driver/mysql 1.10.0 (MPL-2.0) and its
filippo.io/edwards25519 1.2.0 dependency (BSD-3-Clause). Their exact module
checksums are recorded in server/go.sum. License texts were read from the
installed modules; no modifications to those dependency sources were made.
The local MySQL8.0.42 test image is pinned by observed image ID/repository digest
in toolchain.lock.json; it is an existing mirrored amd64 image, not a newly
verified publisher signature. Database credentials are generated locally and
are excluded from source/deliverable archives. Container redistribution/SBOM
remains a release task.

The WebSocket gateway uses Gorilla WebSocket 1.5.3 (BSD-2-Clause), pinned in
server/go.mod and go.sum. Its unmodified license is copied to
licenses/gorilla-websocket-BSD-2-Clause.txt from the installed Go module.
Primary project/API: https://github.com/gorilla/websocket and
https://pkg.go.dev/github.com/gorilla/websocket. It is a server dependency and
is not added to Android/H5 bundles. The token implementation is original
project code using Go standard-library HMAC-SHA256 and crypto/rand.

Linux image builds preserve the LICENSE, NOTICE, COPYING, COPYRIGHT and PATENTS
files found in their exact dependency sources under
`/usr/share/doc/billiards/dependencies`. The Worker includes the pinned C++
dependency sources' notices, including downloaded gRPC submodules, and the
toolchain lock. The Go image includes toolchain/module notices, `go version -m`
build information and a module inventory. These are dependency provenance and
notice artifacts; they are not a claim of a completed commercial license audit.

The public Harmony HAR consolidates the notices for its Cocos and native
runtime inputs in `THIRD_PARTY_NOTICES.txt`. It copies the original Boost
Software License for [Boost 1.78.0](https://github.com/boostorg/boost/blob/boost-1.78.0/LICENSE_1_0.txt),
the [libwebsockets 2.4.2 license](https://github.com/warmcat/libwebsockets/blob/v2.4.2/LICENSE),
the [libpng 1.6.37 license](https://github.com/pnggroup/libpng/blob/v1.6.37/LICENSE),
and the README from the [IJG 9d source release](https://www.ijg.org/files/jpegsrc.v9d.tar.gz).
The pinned Creator installation supplies the other engine notices. The HAR
preserves the original Creator declarations for the Harmony ArkTS export,
C++ templates, the native engine source copy, and the two JS adapters. Android
and iOS keep the original native and JS adapter notices beside the SDK in
`licenses/third_party/licenses/`. The three companion license directories carry
the `LicenseRef-Cocos-Creator-Native-Template` text.
The installed Harmony native SDK supplies the LLVM notice for libc++ and unwind. The license
text for [Mbed TLS 2.28.1](https://github.com/Mbed-TLS/mbedtls/blob/v2.28.1/LICENSE)
matches the repository's Apache-2.0 text, which the PacketVideo MP3 source also
references. The pinned OpenHarmony arm64 [curl archive](https://github.com/cocos/cocos-engine-external/blob/c16ca649a9ab3c40543e989609c34d7bcecf8b7e/openharmony/arm64-v8a/lib/libcurl.a)
contains the runtime string `7.80.0-DEV` (SHA-256
`dad4da076f84f5072d1c1b5fe706b0c036bfebf30986baeee646a7fe6e4926e6`).
The [shipped header](https://github.com/cocos/cocos-engine-external/blob/c16ca649a9ab3c40543e989609c34d7bcecf8b7e/openharmony/arm64-v8a/include/curl/curlver.h)
declares `7.74.0-DEV`. The exact curl source commit and final HAR link input
remain open, as do Creator-specific redistribution terms. See [license scope](../LICENSE-SCOPE.md).
