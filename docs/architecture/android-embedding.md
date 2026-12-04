# Android 原生嵌入验证

## 已确认的源码事实

研究对象是官方 Creator 3.8.8 内置 engine，revision
`411f98df047c25902f93440d4b22925c2fb65461`。所有以下路径相对于
`work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native/`。

| 源文件 | 观察到的行为 | 对 SDK 的影响 |
|---|---|---|
| `cocos/platform/android/java/src/com/cocos/lib/CocosActivity.java` | 继承 `GameActivity`；onCreate 设置全屏、音量流和注册音频焦点监听 | 不能要求普通宿主直接继承这一入口 |
| `cocos/platform/android/jni/JniCocosEntry.cpp` | `android_main(android_app*)` 注入 AndroidPlatform，再运行其 loop | 默认启动依赖 GameActivity 的 native glue |
| `cocos/platform/android/AndroidPlatform.cpp` | 从 `_app->activity` 获取 AssetManager；通过 APP_CMD_INIT_WINDOW 创建主窗口并执行 cocos_main | 普通 SurfaceView 需要独立的 surface/生命周期桥接 |
| `cocos/platform/java/modules/SystemWindow.cpp` | 支持外部 ANativeWindow；无外部窗口时 JNI 调用 CocosActivity.createSurface；closeWindow 调用 finishActivity | 外部窗口提供可行接入点，但退出必须避免结束宿主 |
| `cocos/platform/android/java/src/com/cocos/lib/GlobalObject.java` | 接受普通 Activity，但保存静态引用 | 需可靠解绑并抑制过期任务 |

结论：**默认 GameActivity 模板不满足 M1 接入约束**。成功导出/编译此模板只能证明
引擎工具链可用，不能证明普通宿主嵌入已经实现。当前 SDK 没有调用此默认入口，
也没有用其他渲染器代替 Cocos。

## 下一实现切片：Cocos Android 平台适配器

保留 Cocos 渲染、脚本及资源格式，对平台接入层进行有版本控制的适配：

1. SDK 持有普通 SurfaceView，并由专属引擎线程按序处理 attach/resize/detach、
   暂停/恢复、输入及销毁命令；宿主 UI 线程负责 View 操作。
2. JNI 用 `ANativeWindow_fromSurface` 获取有明确引用计数的窗口，注入 Cocos
   `SystemWindowManager` 外部窗口路径。首个窗口创建后再运行 `cocos_main`。
3. Surface 销毁必须等待引擎停止访问窗口的明确确认，之后释放 ANativeWindow。
   阻塞上限、异常关闭与渲染线程退出需以设备测试验证，不能仅靠 Java 容器移除。
4. 将 GameActivity 的命令循环替换为 SDK 命令队列，保留 Cocos 的窗口/触摸事件，
   审核所有 Activity 类型假设。补丁对固定 revision 应用，版本不匹配时构建失败。
5. 主窗口关闭只释放 SDK 窗口；去掉宿主全屏、屏幕方向、音频焦点、音量流、
   keep-screen-on 等默认副作用。声音启用状态只影响游戏自身声音。
6. 加载成功须由真实场景完成加载/首帧确认回传；`100%` 不得由计时器或空容器触发。
   每个回调携带会话代际，在主线程投递前确认会话仍然有效。
7. 分开运行时与会话寿命：先验证引擎能否完整退出后再次初始化；若采用显式缓存运行时，
   必须明确资源基线、宿主解绑和最终 `release()` 行为，并更新架构记录。

该适配器现已在 android/runtime/ 实现，普通宿主加载/触摸/100 次释放的模拟器证据见 verification/m1-embedded-report.md。完整门禁仍需通过同一宿主页面内的
局部嵌入、重挂、旋转/调整大小、100 次创建释放、前后台与音频中断测试，才能进入 M2。

## 证据与参考

- 本地日志：`work/cocos-android-export.log`、`work/cocos-native-build.log`。
- [Creator 命令行发布](https://docs.cocos.com/creator/3.8/manual/en/editor/publish/publish-in-command-line.html)：
  使用 JSON 配置导出，脚本处理其成功退出码 36。
- [Android 构建参数](https://docs.cocos.com/creator/3.8/manual/en/editor/publish/android/build-options-android.html)：
  在配置中传入 SDK、NDK、JDK 路径；不改用户全局偏好。

Creator 导出曾在缺失脚本时仍返回 36，现已修复场景脚本标识，并在导出脚本中增加
缺失组件/插件失败日志检查。SDK 的 `ENGINE_UNAVAILABLE` 状态保留至适配完成。

## 已实现适配（2026-09-11）

EmbeddedPlatform 派生 AndroidPlatform，自行注册系统接口并使用外部窗口；不调用
GameActivity 命令循环。Java HandlerThread 驱动 Cocos runTask，输入广播为 Cocos TouchEvent。
EmbeddedWindow 禁止 finishActivity。native Dispose 使用 Cocos 应用/引擎销毁路径。
C++ practice.cpp 经自定义 JSB 函数暴露给与 H5 相同的 TS 页面。

详细实测、内存采样和待解决的启动/超时风险均记录于 m1-embedded-report.md。
