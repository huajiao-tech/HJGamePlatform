# H5 真实浏览器输入回归

`h5-input.cjs` 通过 Playwright 驱动实际 Chrome、Cocos WebGL 与 Wasm，
输入使用浏览器鼠标、键盘和触屏模拟，不直接调用游戏处理函数。
读取组件状态用于断言，截图用于单独检查球杆可见性。

先启动已构建 H5 的本地 HTTP 服务，再执行：

```bash
H5_URL=http://127.0.0.1:8088/ \
PLAYWRIGHT_CORE_PATH=/absolute/path/to/playwright-core \
CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
node tests/browser/h5-input.cjs
```

使用现有 Playwright Core 1.61.1 和本机 Chrome；本脚本不下载浏览器。
`PLAYWRIGHT_CORE_PATH` 省略时按 Node 的模块路径查找 `playwright-core`。
`H5_EVIDENCE` 可修改截图/JSON输出目录，默认 `work/h5-browser-input`。
不需要解锁 Mac；不操作用户已有浏览器、标签页或个人资料。

覆盖横屏和窄竖屏下的加载/焦点、鼠标开始/瞄准/蓄力/出杆、物理运动与停稳、
键盘角度/力度/出杆、失焦取消、显式按钮出杆及移动端触屏模拟。
初始/停稳截图需要人工检查球杆；脚本不把“绘制指令存在”等同于视觉验收。
Software WebGL 只用于功能验证，不能作为设备帧率、手机触屏手感或实际听音证据。

平台 V2 联机入口见[独立大厅](../../demo/standalone/README.md)。
