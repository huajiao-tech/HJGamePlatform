---
status: accepted implementation detail within approved architecture
owner: billiards-sdk
last_reviewed: 2026-09-11
upstream_docs:
  - docs/architecture/system-design.md
  - docs/product/scope.md
next_action: implement and verify the Worker, then integrate the room service
---
# 每杆从可信停稳快照计算完整轨迹

## Context

Go负责房间、身份、超时和持久化；C++负责动力学和裁判。浏览器/Android浮点可略有差异，
不能依赖两端自行计算后恰好一致。当前共享核心单实例，不可直接并发复用全局状态。

## Decision

Go向独立C++ gRPC Worker传停稳快照和一条操作。Worker用共享核心生成完整轨迹、
新停稳快照及裁判结果。计算时不推进房间时钟；Go在持久化接受结果后设定播放起止时间。

新增独立同步轨迹观察接口，在实际碰撞和固定采样点捕获所有球位置，保留同一时间内的事件顺序。
不用会丢数据的音效队列充当轨迹协议。Worker内部一次只计算一个请求，忙时显式返回RESOURCE_EXHAUSTED；
房间服务后续用有界重试/Worker池扩容。每次从请求快照恢复，Worker重启不承担房间恢复职责。

检查点只保存停稳球的位置/活动状态和规则；速度/角速度须为零。运动中恢复使用已持久化轨迹与
服务器播放时间，不需要在另一台客户端恢复中途浮点模拟。Go必须只使用自己的可信快照，不能透传客户端球位。

## Consequences

- 共享核心不绑定Cocos，可在Linux服务端运行；避免客户端作弊结果和跨端逐位一致依赖。
- 为RPC约束轨迹数量、计算时长、请求尺寸和取消行为，超限整个请求失败，不能返回截断的成功轨迹。
- 代价是完整轨迹带宽与播放前计算延迟，需要基准测量后调整采样/压缩。
- 已考虑每次重放整局操作：可以作为测试证据，但对长对局计算会随杆数增长；本实现使用固定大小停稳快照。
- 已考虑Worker长期持有房间状态：扩容/崩溃恢复更复杂；当前首版使用无状态计算，持久化权威归Go/MySQL。
- 不是架构替换；原计划明确要求权威Worker与服务器播放时钟。历史版本继续按原已批准固定版本恢复。
