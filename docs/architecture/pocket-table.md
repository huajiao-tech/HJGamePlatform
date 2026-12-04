# 桌球几何与袋口

联网桌球的计算模式为 `protocol=2 / physics=5 / rules=1 / table=4`。桌面坐标原点在中心，半宽 0.477 m、半长 0.955 m、球半径 0.028575 m。WebAssembly 和 Worker 以 200 Hz 推进，共用配套的几何和[计算身份](computation-identity.md)。

[权威实现](../../core/src/pose_physics.cpp)返回台面、库边、袋口和球半径，供碰撞、放球、瞄准和渲染配对。开球前白球中心限制在近端 `y ≤ -0.5509 m`。犯规或超时后按全台合法区域放置自由球。

## 六袋与呈现

物理根据球心与袋口捕获区域的位置关系进入落袋过程。球在 `Falling` 阶段退出台面碰撞，仍播放落袋；`InPocket` 后隐藏球体。渲染使用确认的球位置、姿态和状态，展示帧不充当下一杆计算输入。

参数来源见[工具链锁](../../toolchain.lock.json)中的 pooltool v0.6.0 数值参考和[授权范围](../../LICENSE-SCOPE.md#桌球物理内核)。配套计算与展示检查见[桌球架构](../games/billiards/architecture.md)和[同杆回归](../../tests/simulation/README.md)。
