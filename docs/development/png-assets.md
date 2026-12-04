# PNG 资源压缩

在仓库根目录执行以下操作；游戏资源归属与交付入口见[构建与资源](build-and-resources.md)。压缩工具和校验版本以[根工具链锁](../../toolchain.lock.json)为准。

macOS arm64 使用 Python 3.12 或更新版本执行 `python3 scripts/setup-png-tools.py`，将锁定版本的 pngquant、oxipng 和独立 Pillow 环境安装到 `work/tools/`。工具只参与构建，不进入游戏包。

```sh
work/tools/png-python/bin/python3 scripts/optimize-game-png.py source --dry-run
work/tools/png-python/bin/python3 scripts/optimize-game-png.py source \
  --report work/png-compression/source.json --backup-dir work/png-compression/source-before
work/tools/png-python/bin/python3 -m unittest discover -s tests -p 'test_optimize_game_png.py'
```

源图保持 PNG、尺寸、资源 UUID 和 Sprite 裁剪边界。独立图片只量化一次，球图标源图使用无损优化；Android 导出后自动压缩新生成的图集，不依赖图集文件名。当前量化质量为 `75-75`，以 pngquant 的质量评分为准；黑、白、球桌底色上的合成 PSNR 用于记录误差，也可通过 `--min-psnr` 增加门槛。不满足量化质量或结构检查的图片保留更小的现有或无损结果。`--dry-run` 计算候选但不覆盖源图；`--report` 可另外保存大小、画质、工具版本与 SHA-256。调整已压缩图片的质量时，用 `--original-source-root <原图目录>` 从原始 PNG 重新生成候选，避免在调色板图片上叠加损失；`--backup-dir` 保存替换前的文件。Android 导出报告位于 `work/png-compression/export.json`。其他平台可安装同版本工具，通过 `BILLIARDS_PNG_PYTHON`、`--pngquant` 和 `--oxipng` 指定本地路径。
