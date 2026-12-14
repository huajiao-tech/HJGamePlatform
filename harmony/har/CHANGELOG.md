<!-- SPDX-FileCopyrightText: 2026 Game Platform contributors -->
<!-- SPDX-License-Identifier: LGPL-2.1-only -->

# 游戏平台 Harmony SDK 版本记录

## 0.4.4

- 鸿蒙 HAR 仅声明网络访问权限 `ohos.permission.INTERNET`，用于读取游戏目录、下载资源和建立联机会话。
- 移除未使用的运动传感器订阅与网络状态查询。继续监听系统显示变化以适配屏幕方向、尺寸和安全边距。

## 0.4.3

- 移除鸿蒙 HAR 中未使用的系统振动调用。大西瓜的摇箱玩法、动画和音效保持原有行为。

## 0.4.2

- 提供 `GamePlatformV2` 宿主接口，支持加载游戏、续期、离座与销毁。宿主提供服务地址和登录凭证。
- HAR 内置 Launcher，桌球、五子棋和合成大西瓜使用服务端下发的独立资源 ZIP。资源清单的 `schemaVersion` 必须为 `4`。现有 Schema 3 资源须重建并在平台更新资源登记后才能加载。
- 构建目标为 HarmonyOS API 26、ARM64，声明最低 API 14。采用 Cocos Creator 3.8.8 运行时，附带项目许可、对应源码入口和第三方声明。
