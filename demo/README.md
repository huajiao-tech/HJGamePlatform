# 桌球外部接入 Demo

从公开源码部署独立大厅、初始化 MySQL 并联机，请从 [独立大厅 Quickstart](standalone/README.md) 开始。

独立 Go 模块和进程，用户、房间、成员、凭证与重试意图均在内存。固定 TEST、单副本、Recreate。浏览器组件版本为 `0.1.0`，包标识 `dev.gameplatform.demo.web`；Android/iOS 宿主包标识为 `dev.gameplatform.demo`。使用外部应用的 V2 回调接入桌球。

## 构建与验证

使用根锁中的 Go 1.26.2、Node 20、Creator 3.8.8、LLVM 22.1.8 及 NDK28 LLD。通过 `WASM_CLANG` 指定已核验编译器；`COCOS_CREATOR` 与 `ANDROID_SDK_ROOT` 选择现有安装，`HJGAME_NINJA` 选择 Ninja 1.12.1。工具及生成物留在忽略目录。

```sh
GOTOOLCHAIN=local ../work/tools/go/bin/go test -race -count=1 -timeout=30s ./...
GOTOOLCHAIN=local ../work/tools/go/bin/go vet -race ./...
node --test web/tests/*.test.mjs
GOTOOLCHAIN=local ../work/tools/go/bin/go build -trimpath -o ../work/game-platform-demo ./cmd/demo
HJGAME_NODE=/absolute/path/to/node20 bash scripts/build-web.sh
```

上述命令从 `demo/` 执行。Web 构建通过 `DEMO_PUBLIC_ORIGIN` 选择外部 HTTPS 地址。Web 构建会实际导出 Cocos 和 WASM，生成 ZIP、从同一 ZIP 展开的文件及发行映射，位于仓库 `dist/demo-web/`。releaseId 为完整清单摘要，不含 URL 或外层 ZIP 哈希；清单保留源码 SHA、工具链、桥版本和逐文件摘要。启动时流式验证 ZIP 与展开文件，拒绝未知资源快照。后续镜像保留当前与上一发行；首次发行没有上一版。

服务配置：`DEMO_ENV=test`、`DEMO_LISTEN=:8080`、`DEMO_PUBLIC_ORIGIN`、`DEMO_PLATFORM_ORIGIN`（实际同源 TEST HTTPS Origin）、`DEMO_APP_ID`、公开 `DEMO_APP_KEY`、私密 `DEMO_COMMUNICATION_KEY_BASE64`、`DEMO_WEB_ROOT`（校验后的发行目录）和 `DEMO_BUILD_SHA`。从执行方私密环境加载后运行二进制；不能将密钥写入源码、命令记录或前端。配置拒绝 prod。

## 用户与同房操作

`/demo/` 自动建独立用户；`/demo/?uid=alice` 选择调试身份。点击“创建桌球房间”，或直接从房间列表加入；也可展开手动入口粘贴完整房号/同源邀请链接。邀请链接不携带用户身份，第二个页面自动得到不同用户。房号由 Go 统一生成，三端复用同一完整 roomId；每端各自创建会得到两间独立房。

进入 Demo 房间后，仍通过真实游戏 UI 入座、准备与开始。“退出房间”先等待真实离座与引擎/页面释放，再撤销本次 membership；“关闭整间房”影响所有参与者，只有平台完整关闭事实才显示已关闭。关闭中、上游失败或查询 not_found 不视为成功。

页面不使用 localStorage 保存身份或票据，也不从 query 接受平台地址。续票、补码和销毁限定当前用户/游戏/房间/代次。新房号含 bootId，重启后旧房明确返回 demo_reset，不隐式新建。

## 更新和故障恢复

只对 Demo 应用关闭新入口并执行已有 `drain-app`，确认停用与玩法关闭后 Recreate 更新自己的单 Pod。检查 health/readiness、不可变资源与三条授权，再按当前 revision 显式启用应用。不能遗漏 drain 后的重新启用，也不通过修改其他应用或会话恢复。

SIGTERM 立即撤 readiness 和新资格，所有房间共享最多 20 秒关闭预算，再使用最多 5 秒 HTTP shutdown。内存不恢复；崩溃或未确认关房由外部隔离和 Demo 自己的 drain-app 收敛，确认排空后重新开放。ticket/资格到期不代表整房已关闭。Web 指针回退保留数据且只更新本 Demo；不得恢复不认识 Web 行的共享平台。

应用登记参见 [V2 应用接入](../docs/integration/application-v2.md)。

## 共享房间大厅

三端大厅提供房间列表、加入、复制邀请与关闭；前台大厅立即读取并每5秒刷新，也可手动刷新。进入游戏和退到后台会停止列表轮询，返回大厅立即刷新；迟到响应不得替换当前游戏。列表成员数是未撤销的加入资格数，不等于在线/入座人数。Web复制失败时展示可选中的完整文本供手动复制。

`GET /demo/api/rooms`返回`{boot_id, rooms:[{room_id,mg_id,state,created_by,created_at,member_count}]}`，仅包含open/closing房间、最新创建在前，不泄露成员资格或凭证，也不延长闲置TTL。单Pod内存和既有128房容量不变；重启清空列表。

本TEST Demo是共享调试大厅：已经bootstrap的Demo用户无需加入或加载游戏，即可确认关闭列表中的Demo房间。未知用户仍拒绝；完整平台closed事实前保持closing，不显示已关闭。关房结束所有参与者玩法，个人退出只撤销自己的加入资格。SDK、游戏、平台服务、授权登记和资源包均无需变更。
