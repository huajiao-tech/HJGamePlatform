<!-- SPDX-FileCopyrightText: 2026 Game Platform contributors -->
<!-- SPDX-License-Identifier: LGPL-2.1-only -->

# 游戏平台 Harmony SDK 版本记录

## 未发布

- 游戏资源 ZIP 统一使用 Schema 4。宿主升级前应更新现有资源登记。

## 0.4.2

- 提供 `GamePlatformV2` 宿主接口，支持加载游戏、续期、离座与销毁。宿主提供服务地址和登录凭证。
- HAR 内置 Launcher，桌球、五子棋和合成大西瓜通过服务端下发的独立资源包加载，支持 Schema 3 和 4。
- 构建目标为 HarmonyOS API 26、ARM64，声明最低 API 14。采用 Cocos Creator 3.8.8 运行时，附带项目许可、对应源码入口和第三方声明。
