# Harmony GamePlatformV2

Harmony 支持 API 14 及以上设备。平台授权、动态游戏 Bundle 和宿主生命周期见 [Harmony 接入说明](../docs/integration/harmony.md)。

HAR 包含固定 Cocos 引擎、Launcher、通用 ArkTS 门面和已内置的原生扩展。游戏及其音效由 session 选择的 schema3 ZIP 下发。Harmony 游戏使用 Cocos 标准 WebSocket/XHR 和 AudioSource/AudioClip，没有游戏专用 ArkTS 网络代理或原生音频桥。宿主只负责身份授权、视图、生命周期和音量许可。

## 构建

使用已批准的 schema3 构建期环境表 `work/platform-v2/platform-environments.json`，或设置 `GAME_PLATFORM_ENVIRONMENT_FILE` 指向同类文件。测试制品拒绝 prod 初始化；环境地址不属于宿主运行参数。

```sh
python3 scripts/build-harmony-har.py --variant debug
node --test harmony/tests/platform-v2.test.cjs tests/game/*.test.cjs
bash scripts/typecheck-game.sh
```

锁定 Creator3.8.8、Harmony编译API26（SDK `26.0.0`，不锁末尾构建号）、最低API14、arm64-v8a。构建脚本在 `work/harmony-tools` 创建 Creator 隔离副本，仅修改其中 Harmony 引擎，纯 Launcher 工程位于 `work/harmony-runtime`。支持 `COCOS_CREATOR/OHOS_SDK_ROOT/HVIGORW/DEVECO_NODE`。输出 `dist/harmony/game-platform-v2.har`、SHA256 和 manifest，并保存按提交/平台/variant 定位的完整分发目录。新HAR的 `compileSDK` 和engine身份记录实际完整SDK版本，历史HAR身份不修改。

独立Bundle导出使用当前工具的API26编译配置，不再要求安装目标HAR历史使用的API21 SDK。目标Runtime的Creator配置、Launcher、最低API及已有固定导出校验继续按历史提交执行；这不是要求游戏资源与宿主App的API版本完全相同。独立工具包同时携带当前工具链配置和历史Runtime快照。

manifest 包含 SDK/engine 身份、API 基线、原生能力、原始固定导出证明、文件摘要及真实源码脏状态。独立游戏工具会核验固定引擎/Launcher 一致性。未提交的本地开发构建不能用于正式发行或宣称已完成冻结新游戏验收；`runtimeValidated` 在设备验证前保持 false。

桌球Harmony资源单独使用 `game/game.harmony.config.json`，其中Runtime提交须与上述HAR一致；不移动原Android/iOS配置的Runtime指向。使用锁定的Node20与HAR构建生成的隔离Creator，仅导出Harmony：

```sh
HJGAME_CREATOR="$PWD/work/harmony-tools/CocosCreator.app/Contents/MacOS/CocosCreator" \
HJGAME_NODE="/absolute/path/to/node20" \
./hjgame build --config game/game.harmony.config.json --platform harmony --variant debug
```

## 宿主与验证

公开 API、code 续期、声音命令和真实销毁屏障见 [接入说明](../docs/integration/harmony.md)。只有 Cocos 场景就绪、网络认证和权威房间状态齐备才回报 started；下载阶段不使用旧的连接倒计时。一个进程只允许一个活动 controller，真实释放之前的新 load 返回 busy。

`harmony/tests/platform-v2.test.cjs` 验证 ArkTS 门面逻辑。宿主在实际设备上验证领码、联机、音频共存、证书失败、后台无 Surface 时销毁、视图迁移和账号或房间切换。

动态下发验收必须冻结 HAP/HAR 后，再创建此前不存在且不新增原生能力的游戏，随后发布第二版资源并重新授权进入；需记录实际制品摘要和行为。仅已有游戏热修复或开发打包成功不满足该验收。

[旧独立调试宿主](host/README.md)与2026-10-16设备记录对应旧API24/旧模型，不代表当前schema3/直接资源路径已验证。当前版本没有已连接设备时，将设备项目记为未运行，不能沿用历史通过。
