# GamePlatformV2 iOS SDK

V2 targets iOS 15+ on device and Apple Silicon simulator arm64. Start with the
[iOS host guide](../../docs/integration/ios.md) and the shared
[Native V2 contract](../../docs/integration/native-v2.md). This file covers the
SDK package and local verification boundary.

Use the [SDK build guide](../../docs/development/sdk-build.md) to assemble and
verify matching frameworks for the host.

## Package and host API

The normal package contains four matching XCFrameworks: `HJGameCore`,
`HJBilliardsCapability`, `HJGomokuCapability`, and `GamePlatformV2`. Only Core
contains Cocos. Core loads the two Native game libraries and binds them to each
fresh VM; the host does not register per-game capabilities.

Call `initSDK:completion:` with `GPInitParams(appId, appKey, userId, GPServiceConfig)`.
The host supplies a trusted HTTPS root through `GPServiceConfig(baseURL)`.
SDK initialization ensures Core is ready before success; it does not log in,
obtain a Live code, download or run a game. Keep any custom Core setup process-owned.

Use `getMGList` for display; after obtaining a code for the actual target scope,
call `loadMG:listener:` with `GPLoadParams(userId, roomId, code, mgId, language)`.
Retain the SDK/controller and mount the `UIView` from `getGameView`. All APIs and
callbacks run on main. The SDK reads the real bundle identifier itself.
The public API is [GamePlatformV2.h](Platform/GamePlatformV2.h).

## Session resource and identities

The SDK reports the embedded root `VERSION` M.F.B, for example `0.3.0`, as
`sdk_version`. Debug/Release do not change this public business version. Source
SHA, platform and variant remain traceable in the immutable distribution manifest
and artifact coordinates. The facade's current `runtime_version` and
`resource_version` request fields are `2.0.0`; they are different from SDK M.F.B
and from the version inside a game ZIP.

The first authorized session returns `game` with `mg_id`, `module`,
`module_version`, `content_game_id`, `sdk_version` and `resource`
(`url`, `size`, `sha256`, `platform=ios`). Core downloads only this authorized ZIP,
verifies its size/SHA, game/platform manifest, safe paths, archive limits and
Runtime compatibility. The selected resource remains fixed for the session;
renewal may omit `resource` and never changes the package. Direct resource failure
cannot fall back to another SHA or an old catalog. Cache reuse revalidates the
currently authorized bytes.

New hosts configure no game list, catalog URL, engine source or Native capability
registration. The old exact-SDK catalog route still exists for installed legacy
clients and independent Core tools; its signature/channel policy is a separate
path, not a prerequisite or fallback for the current PlatformSession.

## Startup, renewal and release

`onGameStarted` fires once after scene readiness, authenticated connection and
the first authoritative state. Download progress and a mounted view alone do not
imply startup. Tickets refresh during download and the first scene load uses the
latest ticket. `gp_loading` exposes stage and byte counts, with no resource URL,
private path, code or ticket. `onExpireCode` asks the host to obtain a fresh
application code for the same controller/scope; its deadline remains active until
real authentication succeeds.

`notifyStateChange` forwards allowed commands to the selected Bundle. Completion
acknowledges bridge delivery; authoritative outcomes arrive on the listener.
Sound affects game output, never the host audio route or microphone.

Before switching games, accounts, environments, rooms or another owned engine,
call `destroyMG` and wait for `onGameDestroyed`. Core waits for Runtime/VM,
asynchronous work and resource leases to release. Unconfirmed teardown keeps
ownership blocked; an eight-second facade timeout is an error, not completion.
Pausing or hiding the view does not leave a server seat or close the whole
application gameplay. Session revocation is best effort; business-wide closure
belongs to the application's signed `room_close` flow.

## Configuration and local checks

The host supplies one HTTPS root without credentials, path, query or fragment;
the SDK derives WSS on the same host/port at `/v2/ws`. New frameworks do not
contain an environment configuration bundle. Init/session requests omit
`environment`; the required init response field supplies the runtime context.
Invalid service configuration returns 2001; missing/invalid response environment
returns 2013. There is no automatic service fallback or Native-environment rewrite.

```sh
swift test --package-path ios/sdk/Core
sh scripts/test-ios-platform-unit.sh
python3 scripts/test-ios-platform-v2.py --syntax-only
python3 scripts/test-dynamic-tooling.py
python3 scripts/build-dynamic-sdk.py --platform ios --variant debug
python3 scripts/verify-ios-sdk.py --package dist/dynamic-sdk/<SHA>/ios/debug
```

The iOS builder automatically selects a valid Apple signing identity from the
current Mac's keychain search list and reads its Team ID from the public
certificate. No personal identity, fingerprint or Team ID is fixed in the
project. For one team, Release prefers Distribution and Debug prefers
Development, then later certificate expiry and fingerprint. Missing identities
or multiple teams stop the build before export; use `--ios-signing-team-id` or
`--ios-signing-identity` only as an invocation filter when needed. Private keys
stay in the local keychain. Inspect selection without building with
`python3 scripts/ios_signing.py --variant release`.

Each merged XCFramework is signed and verified against the selected team and
certificate before final hashes are generated. The actual identity and per-file
signature checks are recorded in `build-toolchain.json`; the package verifier
uses that record by default. A receiving project can still require its expected
team with `--supplier-team-id`. Switching teams between build machines can
trigger Xcode's origin-change check and requires the receiving team to verify
the change. See [Framework packaging and verification](../../docs/development/sdk-build.md#ios-framework-构建与分发基准).

Run these from the repository root. Core tests execute delivery code on macOS;
Facade unit tests use Foundation doubles at UIKit/Core boundaries. Syntax checks
compile real Core/Objective-C APIs for iPhoneOS arm64 without booting or downloading
a simulator. They do not establish rendering, device signing, networking or
business acceptance. Packaging requires a clean exact source commit; see the
[SDK build guide](../../docs/development/sdk-build.md).

Device acceptance must bind exact frameworks, resources, TEST backend,
application/game grants and real host deployment. Verify cold/cache startup,
End/reopen, renewal, Gomoku and Billiards switching in the same IPA. Historical
passes apply to their original artifacts. A test artifact cannot be promoted as
production output; TEST deployment does not mean production release is complete.

All SDK Framework targets use the shared Xcode template settings. Release builds
archive each device/simulator variant once through the shared `HJGameSDKDistribution`
scheme with `xcodebuild archive`, then combine the
archived frameworks and matching dSYMs using `xcodebuild -create-xcframework`.
The short bundle version comes from `VERSION`; its build version is the positive
candidate suffix of `SDK_DISTRIBUTION_VERSION`. Actual Xcode metadata, interfaces,
resources and archive UUIDs are mandatory gates, including for optional modules.
See the [permanent build baseline](../../docs/development/sdk-build.md#ios-framework-构建与分发基准).
The artifact verifier checks both slices by default; selecting only one target
is diagnostic and does not establish full delivery acceptance. Use `--host-archive`
to verify the frameworks actually embedded in a signed device App archive;
Organizer validation remains a separate required acceptance step when applicable.

For simulator TBB preparation, use the pinned `iosSDK.simulatorTbb` source from
`toolchain.lock.json`; `scripts/build-ios-tbb.py` verifies its source commit and
builds against the actual Creator headers.
