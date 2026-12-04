# Android SDK 按发布版本发现和加载游戏

本决定的SDK版本、游戏白名单和新SDK目录加载部分已被[应用游戏直接资源决定](0009-application-game-direct-resource.md)替代；固定Native初始化和通用会话职责继续有效。

维护者于2026-10-22确认本方案并授权实施。适用范围为Android游戏平台V2；第二个真实游戏由维护者后续指定，不自行登记、发布或验收。

宿主只提供应用/环境、Native当前用户、mgId、真实游戏房间、code和容器。SDK自动报告不可变发布版本，平台结合应用授权及该发布版本的游戏/资源策略返回启动描述。客户端不保存mgId白名单、安装能力表，不接收宿主addCapabilityModule、catalog URL/channel或engineBuildId配置。

SDK发布版本由VERSION、冻结源码提交和平台/variant自动派生；VERSION的三段业务含义、协议版本及构建追溯SHA保持各自职责。一个发布版本对应完整且不可替换的SDK制品，平台版本策略负责游戏支持范围。SDK不再逐游戏解析、匹配或激活Native能力；加载Runtime时初始化该发布版的固定Native接口，每个新JS VM重新绑定。

目录固定公钥、签名、revision、资源身份、大小/摘要及安全解包继续生效。原engineBuildId/Runtime信息只用于发布追溯及离线打包验证，不作为客户端二次能力兼容算法。资源内容选择属于当前应用/会话，不能修改进程级信任或复用旧用户会话。

V2使用通用平台上下文和事件协议。游戏规则及游戏特有状态解释在Bundle中，SDK保持认证、续码、传输、生命周期及真实释放屏障。发布工具、目录/包、Native/Launcher与Android宿主同步迁移，不增加旧版本自动回退。

本决定替代ADR0005及[v2-core-runtime](../v2-core-runtime.md)中Android本地游戏映射、能力注册和宿主固定内容通道的规定；iOS/Harmony的现有交付不在本轮改造范围。代码与实际设备验证分别记录，不以本决定代替验证。
