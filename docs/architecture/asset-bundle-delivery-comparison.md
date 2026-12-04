# 游戏 Bundle 交付

游戏由 Cocos Creator 按目标平台导出 Bundle。Native 加载包使用当前资源清单及完整 Bundle；SDK 校验平台、Runtime 身份、资源大小、SHA-256 和包内文件。宿主使用首次会话选定的资源。

按[资源构建](../development/build-and-resources.md)生成与目标 SDK 配对的 ZIP，按[应用接入](../integration/application-v2.md)写入应用×游戏×平台授权。Web 大厅的构建和验证见[独立大厅](../../demo/standalone/README.md)。
