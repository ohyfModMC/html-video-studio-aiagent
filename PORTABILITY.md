# 不是创造模式能用吗？别的工具能用吗？

两个问题分开答，都讲清楚边界。

> 完整文档在根目录 [README.md](README.md)；本文件只回答「不是创造模式 / 换别的工具能不能用」。

> 文中 `<studio>` = 你自己放这个文件夹的位置（Windows 例如 `D:\tools\html-video-studio`，
> macOS/Linux 例如 `~/tools/html-video-studio`）。

---

## 一、不是创造模式（没有 Cordis 工具）

**引擎照常能用，只是没有插件面板和 `video_*` 工具。**

| 能力 | 创造模式（有 cordis 工具） | 普通模式 / 子代理 / 纯 CLI |
| --- | --- | --- |
| 写 HTML 场景、渲染 MP4 | ✅ | ✅ |
| 音效合成 | ✅ | ✅ |
| 探测 / 抽帧 / 逐帧分析 / 叠图 / 图片处理 | ✅ | ✅ |
| 会话里的可视化面板 | ✅ | ❌ |
| 模型工具 `video_render` 等 | ✅ | ❌（改用命令行） |

原因：引擎就是一堆 `.mjs` 脚本，任何 agent 都能用「跑命令」的普通能力调用它。

普通模式里的指令写法（任何 agent 都懂）：

```text
用 <studio>\bin\render.mjs 渲染 D:\项目\project.json，
参数按 USAGE.md 来；先出 3 张静帧，再渲染整片，最后把输出路径和文件大小报给我。
```

> 如果该 agent 连「跑命令」都不许（纯只读/受限沙箱），那就只剩「手工把 HTML 贴给我看」这条路——
> 这种环境本来就无法产出视频文件。

---

## 二、别的软件能用吗（Claude Code / Cursor / Codex / 其它 AI IDE）

**能。引擎零依赖，只要求三样东西：**

1. Node ≥ 20（内置 WebSocket + zstd）
2. Chrome 或 Edge（无头渲染）
3. ffmpeg（含 ffprobe，编码与媒体处理）

实测本项目：`node v22.23.1` + `Chrome 151` + `ffmpeg 6.x (D:\ffmpeg)`，`package.json` 里
**dependencies / devDependencies 都是空的**，源码里没有任何 npm 包引用。

### 各工具怎么接

| 工具 | 怎么用 |
| --- | --- |
| **Claude Code**（VS Code / CLI） | 它本来就能跑 Bash。把 `USAGE.md` 或 `SKILL.md` 的内容贴进它的 `CLAUDE.md` / 项目说明，然后让它 `node bin/render.mjs render ...` |
| **Cursor / Windsurf / 其它 AI IDE** | 同上，贴进项目规则文件；引擎在同一个目录里，直接跑命令 |
| **Codex / 其它 CLI agent** | 给它 `AGENTS.md`（本目录已备），让它读 `SKILL.md` 后照做 |
| **Python 脚本 / CI** | 用 `subprocess` 调 `node bin/render.mjs ...`，读 stdout 的 JSON 和 stderr 的 `@@PROGRESS` 行 |
| **任意一次性调用** | `node render.mjs frame <project> --at 2.5` 之类的单命令都可用 |

### 跨平台

- **Windows**：开箱即用（本项目环境）。
- **macOS / Linux**：引擎同样零依赖，只要 `node`、`chrome`/`chromium`、`ffmpeg` 在 PATH 里。
  浏览器与 ffmpeg 的查找顺序：显式参数 → `DSH_CHROME_PATH` / `DSH_FFMPEG_PATH`
  → 常见安装路径 → 扫 PATH。macOS 若想让场景加载本地图片，注意 `file://` 限制（引擎已带
  `--allow-file-access-from-files`）。

### 其它工具拿不到的东西

| 只有 DSH 有 | 别的工具替代方案 |
| --- | --- |
| `video_review` / `media_review`（自动调视觉模型） | 让该工具自己的多模态能力看 `frame` 输出的 PNG，或把 PNG 路径贴给能看图的模型 |
| `video_studio_job`（进度查询工具） | 解析 stderr 的 `@@PROGRESS {"written":..,"total":..}` 行 |
| 会话里的面板 | 无（用命令行 + 自己看输出图） |
| `cordis_define` 安装流程 | 不需要——直接跑命令即可 |

---

## 三、把引擎交给别的工具的最短路径

```powershell
# 1) 目标机器上确认三件套
node -v ; ffmpeg -version ; (chrome 或 edge 存在)
# 2) 把整个文件夹拷过去（引擎零依赖，不需要 npm install）
# 3) 自检
node <新位置>\bin\render.mjs check       # 期望 "ok": true
# 4) 冒烟
node <新位置>\bin\render.mjs render examples\avg-demo\tiny.json
```

给那个工具的说明书优先级：

```
USAGE.md          ← 人 + AI 通用，先读这个
SKILL.md          ← AI 作业手册（场景确定性约定、音效 kit 全 API、性能与排错）
AGENTS.md         ← 放在仓库根，其它 agent 打开目录就能看到
```

> 想验证「能不能跑在别的环境」：`node cordis/check-portability.mjs`
> 它会列出引擎用到的所有 import，确认没有 npm 依赖、没有 DSH 专用 API。
