# 游戏资源选择

平台 V2 依据应用、游戏、平台和 SDK 版本校验授权。连接方以首次会话返回的 `game.resource` 为准，续票保留已经选定的资源。资源指针更新在新会话生效。SDK 使用服务器提供的 SHA-256 校验下载和匹配的本地缓存。

接入方按[应用 V2](../integration/application-v2.md)登记资源，按[Native 契约](../integration/native-v2.md)处理会话、释放和重新加载。使用签名目录协议的 SDK 另见内容服务。
