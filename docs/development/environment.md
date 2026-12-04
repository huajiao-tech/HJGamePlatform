# 开发环境

本仓库同时维护平台服务、Android/iOS SDK、Harmony 相关实现和游戏工具。按本次目标准备工具，以[根工具链锁](../../toolchain.lock.json)、游戏工程自己的锁及实际构建入口为准；旧验证报告中的某台机器是否装过 Xcode、AVD 名称或设备序列号不是环境要求。

## 环境检查与工具来源

在仓库根目录执行适用的只读检查：

```sh
source scripts/env.sh
python3 scripts/doctor.py --profile core
python3 scripts/doctor.py --profile android
python3 scripts/doctor.py --profile ios
python3 scripts/doctor.py --profile harmony
```

`scripts/env.sh` 只为当前 shell 选择工具，不改系统 Xcode/Node。`ANDROID_SDK_ROOT`优先使用显式值，否则为仓库`work/android-sdk`；Creator采用下述显式共享配置，不再回退到worktree内安装目录。未设置 `JAVA_HOME` 时依次查找仓库 Corretto 17 和本机 Homebrew JDK 17，并把锁定 Android CMake、ADB、JDK 加入 PATH。[doctor](../../scripts/doctor.py)只发现工具，不安装、不接受许可。

| 目标 | 当前锁定输入与条件 |
| --- | --- |
| 游戏导出 | Creator 3.8.8；游戏工程 Node 20、TypeScript 5.9.3 和 npm lock；游戏 `hjgame doctor` 还校验精确 SDK 制品 |
| Android | JDK 17，compile SDK 35、build-tools 35.0.0、NDK 28.0.13004108、CMake 3.31.1、Ninja 1.12.1、Gradle wrapper 8.11.1；当前 SDK 游戏运行最低 API 29、arm64-v8a |
| iOS SDK | 已安装的完整 Xcode、iPhoneOS SDK 与 Creator；当前 SDK 最低 iOS 15，动态分发为真机 arm64；检查到 Simulator SDK 不代表当前动态 SDK 支持模拟器 |
| Harmony | Native SDK 26.0.0（编译 API 26）、最低运行 API 14、arm64-v8a。需 DevEco、hvigorw、ohpm、hdc。接入范围见[端说明](../integration/harmony.md)。 |
| 共享 C++ / Go 服务 | C++17 与锁定 CMake/依赖；Go 1.26.2 及 `server/go.sum`，实际服务构建见[服务端说明](../../server/README.md) |

取得工具时使用锁文件中的 URL、归档哈希和版本。已安装工具可通过明确环境变量复用；不要把个人绝对路径写进交付配置。Android 官方 CMake 版本允许 `-g<hash>` 后缀，主版本仍须一致；Ninja 必须精确匹配。可用 `HJGAME_NINJA=/绝对路径/ninja` 指定已安装版本，不覆盖系统或 SDK 工具。

`hjgame`通过`HJGAME_NODE`选择锁定Node；Creator使用上文显式配置。子进程使用该 Node 的 PATH。iOS 导出显式读取已安装 iPhoneOS SDK，避免继承其他构建留下的 macOS SDKROOT；这些设置只影响本次子进程。若本机 Python 缺独立证书库，可显式配置已信任 CA，不能关闭 TLS 校验。

`doctor.py` 的末尾 PENDING/deferred 文案保留了早期 SDK 里程碑，不能据此认定所有 iOS SDK 尚未实施；判断工具是否齐备看 checks，判断制品/运行是否可用看实际构建和对应设备证据。

## 跨工作区共享Creator

Creator 3.8.8 安装在独立于仓库和 worktree 的固定位置，由多个工作区共享，避免每个 worktree 重复下载。`hjgame doctor/build/dev/release`、`scripts/env.sh` 和 `scripts/export-dynamic-cocos.py` 必须显式配置 Creator：优先读取非空的 `HJGAME_CREATOR`，否则读取非空的 `COCOS_CREATOR`。两者都未配置或为空时立即报错；选中的路径不是可执行文件时同样失败，不尝试低优先级配置，也不使用仓库内默认安装路径。

例如在 shell 配置中同时设置两个变量（路径按实际安装位置填写，必须指向 `.app` 内的可执行文件）：

```sh
export COCOS_CREATOR="/Applications/Cocos/Creator/3.8.8/CocosCreator.app/Contents/MacOS/CocosCreator"
export HJGAME_CREATOR="$COCOS_CREATOR"
```

新启动的 shell 继承配置后，各工作区直接复用同一份安装。`scripts/env.sh` 将选中的可执行文件路径统一导出为两个变量；它不下载或安装 Creator。`hjgame init/kit` 和仅关闭 USB 本地模式的 `dev --disable-local` 不需要调用 Creator，不要求配置该路径。

部分SDK下游构建仍有固定Creator工具路径限制，见[SDK组装](sdk-build.md)；不要把上述已修入口推定为所有历史脚本均已改造。

## 设备与生成目录

Android/iOS 调试前先检查已连接且可用的物理设备，并优先使用。Android 可用 `adb devices -l`，iOS 可用已安装 Xcode 的 `xcrun devicectl list devices` 查看；后续命令固定明确 serial/UDID。只有物理设备不可用或不能覆盖场景时才用已有模拟器，并说明原因。下载模拟器、运行时或系统镜像须先说明必要性和下载内容并取得用户明确确认；不得借构建/调试命令隐式触发下载。

Creator 的 `temp/`、`library/`、`build/`、原生生成目录和 SDK 输出不入库。工具、下载依赖及分发物放忽略的 `work/`、`build/`、`dist/`；游戏隔离导出放游戏工程 `.hjgame/exports/`。多个工作区共享同一 Creator 进程锁，每次导出使用独立目录，失败日志保留，避免复用损坏的 `.meta` 或历史导入结果。

旧 Android 模拟器曾使用 API35 arm64、4 KB 页，旧 iOS 本地 Demo 曾使用模拟器；这些专项结果只能证明原候选，不能替代真机、16 KB、完整 SDK、联网或性能验收。设备测试入口的适用范围见[验证文档](../verification/README.md)。
