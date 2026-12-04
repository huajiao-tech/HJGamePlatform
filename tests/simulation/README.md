# 桌球计算验证

桌球 Web 和通用客户端运行共享 C++ 核心的 200 Hz WebAssembly 构建。Android、鸿蒙 TEST Demo 通过原生桥使用 240 Hz 模式。两种模式分别核对同杆轨迹和计算身份。

```sh
export WASI_SDK_PATH=/absolute/path/to/wasi-sdk-27.0
bash scripts/build-wasm.sh
node --test game/tests/cpp-simulation.test.cjs game/tests/pose-playback.test.cjs game/tests/rolling-prediction.test.cjs
BILLIARDS_WORKER_BINARY="$PWD/build/worker/billiards_worker" BILLIARDS_WORKER_PARITY_FIXTURE="$PWD/work/worker-fixture.json" go test -C server ./internal/compute -run '^TestWorker200HzPoseContract$' -count=1 -v
node tests/simulation/worker-parity.cjs work/worker-fixture.json
python3 scripts/generate-simulation-id.py --check
```

Wasm 用例覆盖计算身份、停稳恢复、八球练习、预测与展示交接。真实 Worker 的对照与设备联机分别验证。原生双端使用对应 C++ 计算身份及 `tests/core/native_demo_parity_tests.cpp`。
