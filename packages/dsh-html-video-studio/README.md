# @dsh/html-video-studio

DSH 插件包：把 HTML/AVG 场景逐帧渲染成带音效的 MP4，并提供媒体处理与视觉评审工具。
**自带完整引擎副本**（`engine/`），安装后不依赖仓库其他目录。

## 安装

```sh
# 从本仓库（先生成 engine/）
node ../../scripts/sync-engine.mjs
dsh plugin --profile web add ../../dsh-html-video-studio-0.1.0.tgz

# 发布之后
dsh plugin --profile web add @dsh/html-video-studio
```

装完重启 profile。工具与面板随会话出现，详见仓库根 README。

## 结构

| 文件 | 作用 |
| --- | --- |
| `lib/index.js` | Host 半部：13 个模型工具；路径全部由 `import.meta.url` 推导 |
| `lib/client.js` | Client 半部：会话面板（场景/预览/时间轴/渲染/媒体） |
| `plugins.mjs` | DSH 装载入口，导出插件定义 |
| `engine/` | 引擎副本（**构建产物，git 忽略**），由 `scripts/sync-engine.mjs` 生成 |
| `test/smoke.mjs` | 用包内引擎做端到端冒烟：`npm test` |

## 引擎目录覆盖

默认使用包内 `engine/`。想指向外部引擎（例如开发时热更新）：

```powershell
$env:DSH_STUDIO_DIR = 'D:\tools\html-video-studio'   # 必须含 bin/render.mjs
```

`video_studio_info().engineDir` 与面板第一行会显示实际使用的目录。

## 依赖

Node ≥ 20、Chrome/Edge、ffmpeg（含 ffprobe）。没有 npm 依赖，安装时不下载浏览器。
Chrome/ffmpeg 可用 `DSH_CHROME_PATH` / `DSH_FFMPEG_PATH` 指定，否则查常见安装路径再查 PATH。

## License

MIT
