# 计算身份与配套约束

`simulationId` 是客户端预测、Go 和 C++ Worker 约定的计算实现指纹，与用户身份凭证、动态资源 `engineBuildId` 和目录 revision 分别管理。

`scripts/generate-simulation-id.py` 的固定输入清单是权威入口。它覆盖完整输入文件字节，包含 Worker；取消轮询等非数学实现修改也会改变身份。源码与生成文件不一致表示生成物过期，不代表已经测出轨迹不同；身份相同也不能替代实际计算回归。

修改任一输入、合并或恢复相关源码后，在最终源码上执行：

```sh
python3 scripts/generate-simulation-id.py
python3 scripts/generate-simulation-id.py --check
python3 scripts/test-simulation-identity.py
```

同一次生成更新 JSON、C 头、Go 和 TypeScript 四处输出。禁止手填摘要、删除输入来复用旧ID或关闭校验。提交、Native/CMake构建、Worker镜像及完整服务端测试都应拒绝过期生成物；变更构建输入后重新构建相应 Native、Go、Worker 和资源，并重新验证制品 manifest。

专门回归在临时树验证：输入变化使只读检查失败且不改写文件；生成后四处输出一致并检查通过；任一生成文件篡改被拒绝；相同输入重复生成确定、恢复输入恢复原身份。它不能代替同起点/参数的真实 Native 预测与 Worker 轨迹、事件和结果对比。

V2桌球 WSS `authenticated.mode` 使用 `room.CurrentVersions()`，与权威状态及 Worker 使用同一模式来源。游戏对缺失/错误 ID 明确失败；客户端预测入口核对权威身份。

## 客户端计算资源

WebAssembly 与 Worker 编译同一 C++ 核心。资源构建校验源码计算身份，加载时对比 Wasm 实际导出的身份。Android、鸿蒙 TEST Demo 在启动时校验 240 Hz 原生桥和对应计算身份。修改计算输入后，成套构建客户端资源与 Worker 并执行[轨迹回归](../../tests/simulation/README.md)。
