# Independent iOS host

Requires Xcode, Ruby `xcodeproj`, and a verified local iOS SDK package with
the four V2 XCFrameworks. Pass the Demo service HTTPS origin explicitly. This
origin supplies the SDK's `GPServiceConfig` and scopes room invitations.

```sh
ruby demo/ios/create.rb --output demo/ios/build/host --team <development-team> \
  --sdk-package /absolute/path/to/ios-sdk --origin https://games.example.test
xcodebuild -project demo/ios/build/host/GamePlatformDemo.xcodeproj \
  -scheme GamePlatformDemo -configuration Debug -destination 'id=<physical-device-UDID>' \
  -derivedDataPath demo/ios/build/DeviceData -allowProvisioningUpdates
xcrun devicectl device install app --device <physical-device-ID> \
  demo/ios/build/DeviceData/Build/Products/Debug-iphoneos/GamePlatformDemo.app
```

Check connected physical devices before choosing a destination. Simulator/runtime
downloads are not part of this command. Bundle ID is `dev.gameplatform.demo`.
The automatically created user lasts for the process. Copy a room ID or an
invitation link under the configured origin between clients.
The standalone Foundation invitation check can run without a device:

```sh
xcrun swiftc demo/ios/Sources/RoomInput.swift demo/ios/Tests/RoomInputTests.swift -o /tmp/demo-room-tests
/tmp/demo-room-tests
```

Loading or compiling alone does not establish real multiplayer acceptance.

For real-device acceptance, add `--ui-automation` when generating a fresh output
and run the `GamePlatformDemoUITests/DemoDeviceTests/testRealDeviceUI` XCTest.
It waits up to 3500 seconds for increasing-ID JSON commands in its own Documents
container. Transfer files using `devicectl device copy to/from --domain-type
appDataContainer --domain-identifier <installed-test-runner-bundle-id>`.
`Documents/command.json` accepts `launch`, `activate`, `home`, `status`, `finish`,
`tap` with a real accessibility `identifier`, `type` with room input `text`, and
`coordinate` with normalized screenshot coordinates `x/y`, and `gesture` with
`x/y`, `toX/toY` and a 0.05–2 second hold. `allowDemoWLAN` handles only the
expected system wireless-data prompt bearing this Demo name, choosing WLAN Only. It writes the actual
App accessibility state to `Documents/result.json` and a real screenshot to
`Documents/screen.png`. Commands operate only this Demo App through XCTest.
They do not inject game state/protocol, bypass SDK authentication, or use a Mock.
The driver and its private command files are separate from the shipped host.
