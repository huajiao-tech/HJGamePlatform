# USB 本地调试与生命周期

USB 只向明确设备上已安装的 Debug App 私有目录传包，不上传、不写数据库、不创建房间。V2 仍先完成真实应用和游戏授权，再按返回的 `content_game_id` 选择本地资源；`mgId` 数字与内容 ID 不互相推导。当前只内置桌球和五子棋的 Native 能力，传入其他 gameId 不等于支持了新游戏。

同一进程仍只有一个活动 Runtime。多游戏表示多款资源同时留在手机；切换必须退出当前游戏、等待真实释放，再进入另一款。当前会话固定原来的校验包与解包目录，传新包、续票或隐藏 View 都不会热换当前会话。

## 当前 V2：一次传多款游戏

先按[环境](environment.md)准备工具。宿主必须在 Core/V2 初始化前显式启用本地入口：Android 检查宿主 `FLAG_DEBUGGABLE`，iOS 使用宿主 Debug 条件调用 `HJGameSDK.enableLocalDevelopment(forDebugHost:)`，鸿蒙继续使用既有 Debug 启动注册。USB 实现在 Release SDK 中也存在，方便 Debug App 消费正式构建的 SDK；Release App 默认不启用。

从一个固定目录运行以下命令，持续使用这个目录保存每个游戏的本地所有者与递增序号。`--package` 可重复，每次每款只传一份，重名 gameId 在连接写入前失败。参数中的文件必须是明确的 SDK 资源 ZIP，工具不会按修改时间猜最新文件，也不会改包内版本。

```sh
./hjgame usb push --device android:明确的设备序列号 --app demo \
  --package /绝对路径/桌球.zip --package /绝对路径/五子棋.zip
./hjgame usb list --device android:明确的设备序列号 --app demo
./hjgame usb mode --device android:明确的设备序列号 --app demo
./hjgame usb mode --device android:明确的设备序列号 --app demo --set network
# 再次启用保留的 USB 包：将 --set network 改为 --set usb。
# iOS 使用 ios:UDID；鸿蒙使用 harmony:serial。非默认包名显式传 --application-id。
```

这条命令只消费已构建资源，不依赖 Creator。构建方式见[构建与资源交付](build-and-resources.md)。真实资源版本保留，不再为 V2 USB 改成 `0.0.0`。工具状态保存在当前目录 `.hjgame/usb-v2/<gameId>/owner.json`；不要删除计数或换目录来绕过所有者校验。多个游戏彼此独立，但同一款游戏仍拒绝其他工作区接管及序号倒退。

### 固定路径与传送事务

| 平台 | 正常网络缓存根（不变） | 每款被接纳的正式 USB ZIP |
| --- | --- | --- |
| Android | `<filesDir>/hjgame-runtime/hjgame/` | `<filesDir>/hjgame-runtime/usb/games/<gameId>/game.zip` |
| iOS | `<Application Support>/hjgame-runtime/` | `<Application Support>/usb/games/<gameId>/game.zip` |
| 鸿蒙 | `<entry.filesDir>/game-platform-v2/content/` | `<entry.filesDir>/game-platform-v2/usb/games/<gameId>/game.zip` |

三端关系固定为 `USB_ROOT = parent(NETWORK_CACHE_ROOT)/usb`，内部后缀一致。iOS 容器 UUID、Android 用户目录和鸿蒙 Ability 沙箱由系统决定，不能把某台设备绝对路径写死。内容 ID 由游戏配置手工维护，当前为 `billiards`、`gomoku`，对应业务 mgId 的授权仍由服务端决定。

1. 配置本机的 USB 开发签名。公开版预置的公钥仅用于构建，占位公钥没有可用的私钥。需要 USB 签名时生成一份独立的 P-256 密钥，随后重建并安装目标 SDK 与调试宿主。CI 可用同样方式为 Native 签名用例临时生成一对密钥。

   ```sh
   umask 077
   key_dir=$(mktemp -d)
   python3 scripts/catalog_signing.py --generate-dev-key "$key_dir/catalog.pem" > "$key_dir/catalog-signing.json"
   cp "$key_dir/catalog-signing.json" content/internal/catalogidentity/catalog-signing.json
   export CONTENT_KEY_FILE="$key_dir/catalog.pem"
   ```

   构建产物和设备只接收公钥与签名。私钥存放在仓库外，开发信任配置仅在本机使用。
2. 先传 `games/<gameId>/incoming/<revision>-<sha256>.zip`，回读/校验完成才写 `pending.json`。CLI 不覆盖 `game.zip`。Android 用 run-as、iOS 用 devicectl App 数据容器、鸿蒙用 HDC entry 私有目录。
3. SDK 在授权后按 gameId 验签、查所有者和序号、核对实际 ZIP 摘要；复用正常资源解包和最低版本检查。全部完成后才把临时 ZIP 接纳为 `game.zip`、写 `current.json` 并移除对应 pending。进程在 ZIP 改名与回执落盘间中断，下次仍可由 pending 核对固定 ZIP 并完成接纳。
4. `usb list` 的 `pending` 只证明待接纳，`accepted` 只证明资源已校验接纳，都不等于已进入场景或完成联网。仍要核对实际游戏、SHA、场景、权威状态及退出释放。

回执是有签名的 `schemaVersion=2 / mode=hjgame-usb` 数据，包含 workspaceId、revision、gameId、version、实际目标 platform、archiveSize、archiveSha256；它不是游戏 manifest 的 schema。最低 SDK 只从校验后的资源清单读取，不在 USB 元数据重复维护。鸿蒙 `games.json` 只是有大小/数量上限的目录发现索引，SDK 不用它授权或选包。

V2 USB 根与网络缓存管理根并列：`mode.json` 保存全 App 模式，`games/<gameId>/` 保存输入与签名回执，`cache/` 保存 USB 专属解包及运行缓存。USB 文件不进入网络缓存目录的递归容量统计；鸿蒙原 `content-local` 迁入 USB 根的 `cache/`。网络缓存路径、内部结构和既有验证不变；iOS USB 缓存不备份。

Android USB 仍位于 Cocos 可写目录 `hjgame-runtime/` 内，Launcher 沿用原绝对路径加载；iOS 保留已有 `file://` 适配；鸿蒙保持原加载机制。SDK 传给引擎的是规范化绝对路径，不包含 `../`，不修改游戏 ZIP。

`mode.json` 只接受 `{"mode":"usb"}` 或 `{"mode":"network"}`。缺目录/缺文件默认网络；非法配置明确失败。宿主未注册 Debug 本地开发时完全跳过此控制文件。网络模式不检查残留 USB 包；USB 模式没有当前游戏回执时继续正常网络资源，已有回执但签名、ZIP、最低版本或身份失败则明确失败，不静默改用旧包或远端。每个会话首次选择时固定模式，不影响已在运行的包，纯页面重开不一定创建新会话。

`usb push` 完成所有请求包传输后，最后写 USB 模式并回读；模式写入失败也返回未完成。B 传送/校验失败不替换 B 的旧正式 ZIP，也不改 A；部分失败不新增自动启用动作，原来已在 USB 模式时已成功暂存的 A 仍可在后续新会话接纳。多包 CLI 不提供整批回滚，`pending` 不代表 SDK 已接纳。更新只清理对应游戏已过时的临时 ZIP，不删除其他游戏、正常网络缓存或运行中的解包租约。

首次启用仍需宿主完成启动注册；之后新增/更新游戏或切模式无需重启 App，但只对允许创建的新会话生效。CLI 查询和列包只读，不创建启用文件。传包、切模式和手机清理按顺序执行；SDK 启动不写 USB 模式。旧完整配置的 `dev --disable-local` 只操作旧协议，不能作为关闭本 V2 入口的证明。

### 手机清理

三端提供 `clearLocalDevelopmentCache`，由宿主现有“清除缓存”接入，无需初始化 Core、登录或联网。没有新旧 USB 数据时直接返回 `cleared`，不创建目录；有数据时先切网络，写入失败返回 `failed/mode_write_failed`。SDK 会话仍加载、运行或等待真实释放时返回 `busy`，保留占用文件；退出游戏后需再执行清理。确认无会话占用后，维护门禁阻止创建新会话，删除 USB 根和已确认的旧 V2 USB 输入；鸿蒙同时清理旧 `game-platform-v2/content-local`。删除失败返回 `failed/delete_failed`，不伪装成功。

不强制结束会话、不以超时当作释放、不排队自动清理。新选择器不再读取旧 `hjgame-dev/games` 或旧候选 `hjgame-dev/usb`；清理覆盖这些专属输入，iOS 旧目录在 Documents 下。正常网络缓存、Android/iOS 历史混合缓存、电脑侧所有者与 revision 不清理。已有资源失败快照及同玩法阻断规则不随切模式/清缓存解除。本次没有新增资源重试；后续成功传包会重新启用 USB。

## 调试信息展示

三端 V2 初始化参数提供可选的 `showinfo`，默认 `false`。显示调试信息和启用 USB 覆盖由宿主分别配置。

信息由 Native View/ArkUI 展示，不改游戏脚本和触控区域：实际 SDK VERSION、资源版本、最低 SDK（未读与缺声明分别展示）、环境、network/usb 来源、缓存命中、固定 USB 位置、当前会话校验使用的缓存 ZIP/Bundle 路径、摘要和阶段。网络配置仍来自原有上下文。显示前不输出完整启动上下文、ticket、appKey、请求头或资源 URL；正常 Release 默认不展示这些私有路径。

更新后先核对“当前会话 ZIP/Bundle + SHA”，再核对固定 USB 位置；固定源包可能已接纳了下一版本，而正在运行的会话仍合法使用自己的旧缓存。Debug 信息与 `onGameStarted`、真实联网及业务操作应分别验收。

## 旧独立 Host / V1 工具

使用四字段配置的 `hjgame dev` 按 [独立导出链路](build-and-resources.md#新旧配置与导出链路) 构建所选平台，然后使用 V2 USB 回执。关闭本地模式后，下次进入游戏时恢复网络资源。

公开版的 USB 调试使用四字段游戏配置和 V2 回执。

```sh
./hjgame dev --config /绝对路径/game.config.json --device android:明确序列号 --app demo
./hjgame dev --device android:明确序列号 --app demo --disable-local
```

Harmony 本地资源调试应使用当前 HAR、宿主和资源包验证覆盖、退出重进和恢复网络模式。

## 核验顺序

核对明确设备、安装 App/SDK 摘要、游戏配置和目标 ZIP → 一次传两款 → A 进入/退出/真实 released → B 进入/退出/真实 released → A 缓存重开。再验证 A 活动时只更新 B、破坏 B 签名/摘要、B 最低版本不足，以及网络正常而本地无效时仍明确失败。Debug/Release 展示、iOS Debug Host + Release SDK、鸿蒙 entry 私有路径要分别核对。当前源码与离线测试不构成这些手机场景已通过的证据。
