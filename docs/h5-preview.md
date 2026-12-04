# 桌球 Web 预览

使用本机 HTTP 服务访问预览。进入解压目录并运行：

```sh
python3 -m http.server 8088 --bind 127.0.0.1
```

在浏览器打开 `http://127.0.0.1:8088/`。部署到静态托管时保留完整目录，包括 `billiards-core.wasm`。单机八球预览使用自带的页面与资源；构建入口为源码仓中的 `scripts/build-h5.sh`。

在仓库内体验平台 V2 联网房间，请按 `demo/standalone/README.md` 启动独立大厅。
