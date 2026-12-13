# AGENTS.md

本仓库是 **HTML/AVG → 逐帧视频** 的渲染引擎（零 npm 依赖：Node + Chrome + ffmpeg）。
任何 agent（Claude Code / Cursor / Codex / 其它）打开这个目录都可以直接用命令行驱动它。

## 先读哪个文件

| 文件 | 用途 |
| --- | --- |
| `USAGE.md` | 完整说明书（人 + AI 通用）：3 步上手、命令表、常见坑 |
| `SKILL.md` | AI 作业手册：项目格式、场景确定性约定、音效 kit 全 API、性能与排错 |
| `PORTABILITY.md` | 不是 DSH 创造模式 / 换其它工具时能做什么、缺什么 |
| `cordis/INSTALL.md` | 只有 DSH 才需要的动态插件安装（其它工具忽略） |
| `prompts/` | 可直接复制的提示词与项目、场景模板 |

## 规则

1. 先自检：`node bin/render.mjs check`，看到 `"ok": true` 再干活。
2. 渲染用命令行，不要试图调用 `video_render` 这类工具（那是 DSH 专属）。
3. 做视频时先出静帧（`frame --at N`）确认构图与文字，再渲染整片。
4. 场景 HTML 的相对路径以**场景文件所在目录**为准，引用项目素材用 `../assets/x.png`
   （`import` 子命令会直接返回可照抄的 `sceneSnippet`）。
5. 场景里不要用 `Date.now()`、无种子随机、CSS `transition`（不可 seek）；用 `@keyframes`
   和可选的 `window.__seek(seconds)`。
6. 渲染是长任务：解析 stderr 里的 `@@PROGRESS {"written":..,"total":..}` 行即可拿到进度；
   stdout 最后一行是完整结果 JSON。
7. 素材处理：`probe` / `frames` / `sheet` / `analyze` / `overlay` / `image` 都在 CLI 里。
8. 没有视觉能力时，把导出的 PNG 路径交给能看图的模型或人。

## 最小流程

```bash
node bin/render.mjs check
node bin/render.mjs render examples/avg-demo/tiny.json       # 3 秒成片，验证链路
node bin/render.mjs frame  <project.json> --at 2.5           # 单帧检查
node bin/render.mjs render <project.json> --workers 2        # 正式渲染
node bin/render.mjs analyze <video.mp4> --fps 2              # 逐帧分析现成视频
node bin/render.mjs overlay <video.mp4> --image logo.png --x 40 --y 40 --width 220
```

依赖：Node ≥ 20、Chrome/Edge、ffmpeg（含 ffprobe）。不需要 `npm install`。
