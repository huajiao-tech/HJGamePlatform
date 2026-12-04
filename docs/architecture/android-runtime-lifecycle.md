# Android 运行时失败与恢复

原生线程拥有 Cocos、物理和窗口；宿主主线程拥有会话、平台 Java 服务和业务回调。
`load()` 创建可嵌入 SurfaceView 后立即返回，随后异步加载原生库和初始化 Cocos。
初始化与首次绘制有独立超时；首次绘制的预算只在宿主允许渲染且有 Surface 时消耗。
加载期间暂停渲染不会被当作场景卡死；此计时与未来联网对局计时无关。

所有正常销毁、初始化异常、运行中异常、超时都进入同一关闭路径：

1. 标记 closing，取消输入和待发送回调，阻止再次调度渲染。
2. 主线程立即标记 Surface 不可继续提交；图形线程跳过该实例的排队提交。
3. 在引擎线程按队列顺序释放已获取的 ANativeWindow 引用，销毁 EGL Surface，再关闭引擎。
4. 引擎完成后，在主线程清理平台服务并释放进程级独占状态。

Surface 创建时在主线程获取原生引用；排队后即使窗口已换代或会话关闭，也由该任务的
finally 路径归还引用。不能直接清空队列，否则会丢失这些引用。SDK 同进程只支持一个
活动实例，因此图形提交的失效标记属于这个唯一实例。

Android 要求 Surface 移除时停止使用它。正常 detach/销毁等待释放屏障；主线程等待上限
为 500ms。测试可在 debug 包缩短上限。若原生调用尚未返回，保留独占隔离状态；新 `load()`
明确返回 SESSION_BUSY，不能用新实例覆盖旧 C++ 单例。旧原生操作返回并完成清理后可以重试。
不能安全强杀正在执行的原生线程，也不终止宿主进程；永久驱动挂起/致命 native signal
不被冒充为已可恢复。

已证实的 EGL 竞争是宿主移除 Surface 后，图形线程仍有最后一帧在途。生成式 Cocos 适配副本
在关闭后跳过 present，并且仅在关闭标记已设置时处理 EGL_BAD_SURFACE / EGL_BAD_NATIVE_WINDOW。
其他 EGL 错误保留日志和 Cocos 调试断言，不能把任意渲染失败改成成功。当前实测后端为 GLES3。
修改通过固定源码哈希校验生成，不改安装的 Cocos 引擎；见 toolchain.lock.json 和
scripts/prepare-embedded-adapter.py。GLES2/Vulkan 等其他后端未据此声称通过。

HWASan 进一步发现 Root 先删除 swapchain，再析构仍引用其纹理的 RenderWindow 帧缓冲。
生成的 Root.cpp 在删除 swapchain 之前显式 destroyWindows 并清除窗口引用，保证图形队列
先销毁帧缓冲，再释放被引用纹理。没有屏蔽 sanitizer，也没有故意泄漏纹理来绕开错误。

GameSession 使用 loadEpoch 区分重试的加载过程；旧加载过程的进度/状态/回放不会串到新加载。
失败会移除旧游戏子视图并允许同一会话重新 load。destroy 幂等，释放 SDK 会话令牌放在 finally
中，避免平台清理异常留下业务层 SESSION_BUSY。平台资源本身未安全清理时仍保留原生隔离。

## 验证入口

`./scripts/test-runtime-failures.sh emulator-5580` 运行真实 Cocos/JNI 故障注入与恢复场景。
`./scripts/test-android-device.sh emulator-5580` 运行原有 100 次真实加载/击球/释放回归。
注入仅在 debug 运行时可配置，不属于对外 SDK API；release 配置拒绝注入。

`./scripts/build-runtime-hwasan.sh` 构建隔离的 HWASan 测试 APK，正常分发仍使用默认构建。
按 [Android NDK HWASan 文档](https://developer.android.com/ndk/guides/hwasan) 使用共享 libc++、
原生编译插桩以及 Android 14+ arm64 的 wrap.sh；结果必须检查实际进程映射和 sanitizer 日志。
构建后运行 `./scripts/test-runtime-hwasan.sh emulator-5580`，保存进程映射、APK 哈希和日志。
构建成功不代表内存验证通过。预编译第三方库不等于已经获得全源码插桩。

执行结论在 verification 报告中记录；此设计文档不是通过证据。
