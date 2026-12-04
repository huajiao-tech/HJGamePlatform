package dev.gameplatform.demo

import dev.billiards.sdk.GamePlatformV2

internal fun sdkInitParams(appId: String, appKey: String, user: String, origin: String) =
    GamePlatformV2.InitParams(appId, appKey, user, GamePlatformV2.ServiceConfig(origin))
