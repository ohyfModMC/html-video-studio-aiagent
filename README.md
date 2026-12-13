# html-video-studio

用 HTML/CSS 写画面，逐帧渲染成**帧精确**的 MP4；音效用 JavaScript 代码合成；也能直接处理现成视频/图片
（探测、抽帧、逐帧分析、把图片叠到画面上）。

零运行时依赖：**Node ≥ 20 + Chrome/Edge + ffmpeg**，不用 `npm install` 装任何东西。

> 所有文档里的 `<studio>` = **本仓库的实际位置**（例如 `D:\tools\html-video-studio`、`~/tools/html-video-studio`）。
> 引擎所有路径都相对自身解析，放哪里都能跑。

**本文目录**

1. [这是什么 / 给谁用](#1-这是什么--给谁用)
2. [30 秒上手](#2-30-秒上手)
3. [项目结构：三个文件](#3-项目结构三个文件)
4. [脚本逐一说明](#4-脚本逐一说明)
5. [DeepSeek Harness：插件编译与安装](#5-deepseek-harness插件编译与安装)
6. [Claude Code / Cursor / Codex 等其它 agent](#6-claude-code--cursor--codex-等其它-agent)
7. [用 AI 做视频：提示词模板](#7-用-ai-做视频提示词模板)
8. [参考：音效 API 与场景约定](#8-参考音效-api-与场景约定)
9. [常见问题](#9-常见问题)
10. [仓库结构与构建产物](#10-仓库结构与构建产物)

---

## 1. 这是什么 / 给谁用

| 你的工具 | 怎么接入 | 跳到 |
| --- | --- | --- |
| **DeepSeek Harness (DSH)** | `dsh plugin add` 安装插件包 → 13 个工具 + 会话面板 | [§5](#5-deepseek-harness插件编译与安装) |
| **Claude Code** | `install-agents.cmd`（或手动放 `SKILL.md`） | [§6](#6-claude-code--cursor--codex-等其它-agent) |
| **Cursor / Codex / 其它 CLI agent** | 仓库根 `AGENTS.md` 自动生效 | [§6](#6-claude-code--cursor--codex-等其它-agent) |
| **Python / CI / 任意脚本** | 直接调命令行，读 stdout JSON | [§4](#4-脚本逐一说明) |
| **人** | 就是这份 README | 往下读 |

功能一览：

- **渲染**：任意 HTML 页面当一个场景，CSS 动画自动定格到每一帧；多场景按时间线拼接。
- **音效**：用 JS 在 `OfflineAudioContext` 里合成（pad / bell / chime / whoosh / impact / 打字声 …），
  与视频混流成 AAC 音轨。
- **媒体**：ffprobe 探测、按 fps/时间抽帧、联系表、逐帧分析（亮度曲线、硬切点、静音段、音量）、
  图片叠到视频、图片缩放裁剪旋转。
- **视觉评审**（仅 DSH）：把渲染帧交给部署里配置的视觉模型点评。
- **不卡**：渲染在独立 Node + 无头 Chrome + ffmpeg 进程里跑，进度经 `@@PROGRESS` 行实时回传。

---

## 2. 30 秒上手

```bash
# 1) 环境自检：>= Node 20 + Chrome/Edge + ffmpeg（含 ffprobe）
node bin/render.mjs check

# 2) 15 秒出第一支片（640×360、3 秒、带音效）
node bin/render.mjs render examples/avg-demo/tiny.json

# 3) 完整示例（1280×720、8.5 秒、两场景 + 配乐，约 50 秒）
node bin/render.mjs render examples/avg-demo/project.json
```

产物在对应项目的 `out/` 目录里。`check` 返回 `{"ok": true, "chrome": "...", "ffmpeg": "..."}` 就说明一切就绪；
`ffmpeg: null` → 装 ffmpeg 并把 bin 目录加进 PATH；`chrome: null` → 装 Chrome 或 Edge。

---

## 3. 项目结构：三个文件

```
我的视频/
├─ project.json      时间线
├─ scenes/01.html    第一个画面（普通网页）
├─ scenes/02.html    第二个画面
└─ assets/           可选：图片、视频素材
```

**project.json**

```json
{
  "name": "我的视频",
  "width": 1280,
  "height": 720,
  "fps": 30,
  "scenes": [
    { "id": "s1", "name": "开场", "html": "scenes/01.html", "duration": 4 },
    { "id": "s2", "name": "结尾", "html": "scenes/02.html", "duration": 3 }
  ],
  "audio": {
    "code": "async (ctx, kit) => { kit.pad({ chord: [110, 164.81, 220], dur: 7, gain: 0.08 }); kit.chime({ start: 3.6 }); kit.fadeMaster({ in: 0.4, out: 0.8 }) }"
  },
  "render": { "workers": 1, "out": "out/我的视频.mp4" }
}
```

字段：`width/height/fps` 决定画布；`scenes[].html` 是相对项目目录的路径（也可用 `inline` 直接写 HTML 字符串）；
`audio.code` 是返回 `async (ctx, kit, info)` 的表达式；`render.workers` 是并行浏览器数，`render.out` 是成片路径。

**scenes/01.html**（普通网页，CSS 动画会被自动定格到每一帧，不需要写时间代码）

```html
<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:#0b1030;color:#fff;font-family:sans-serif;overflow:hidden}
  .t{position:absolute;left:10%;top:40%;font-size:64px;font-weight:800}
  .t span{opacity:0;animation:up .6s ease-out both}
  .t span:nth-child(2){animation-delay:.25s}
  .t span:nth-child(3){animation-delay:.5s}
  @keyframes up{from{opacity:0;transform:translateY(30px)}to{opacity:1;transform:none}}
</style></head><body>
  <div class="t"><span>星</span><span>之</span><span>旅店</span></div>
</body></html>
```

需要逐字台词、计数、canvas 精确绘制时，再加一个钩子：

```html
<script>window.__seek = function (seconds) { /* 按秒更新画面 */ }</script>
```

模板：`prompts/project-template.json`、`prompts/scene-template.html`。

---

## 4. 脚本逐一说明

### 4.1 `bin/render.mjs` —— 引擎 CLI

| 命令 | 说明 | 主要参数 |
| --- | --- | --- |
| `check` | 环境自检（Node/平台/Chrome/ffmpeg） | `--chrome` `--ffmpeg` 指定路径 |
| `state <project.json>` | 解析项目：分辨率、fps、时长、帧数、场景列表 | — |
| `scenes <project.json>` | 输出每个场景的完整 HTML + 注入用的 harness 源码（供面板预览） | — |
| `render <project.json>` | 渲染整片 | `--out` `--workers 1-4` `--no-audio` `--progress-json` |
| `frame <project.json>` | 导出某一秒的单帧 PNG | `--at 2.5` `--out frame.png` |
| `audio <project.json>` | 只渲染音轨成 WAV | `--out out/a.wav` |
| `import <project.json> <图片...>` | 把图片复制进项目 `assets/`，返回可照抄的场景内引用 | `--as name.png` |
| `probe <media>` | ffprobe 探测视频/图片 | — |
| `frames <video>` | 抽帧到图片文件 | `--fps 2` 或 `--times 1,3.5` `--width` `--format png/jpeg` `--out dir` |
| `sheet <video>` | 联系表（一图看全片） | `--fps 1` `--cols 4` `--rows 3` `--width 320` `--out sheet.jpg` |
| `analyze <video>` | 逐帧分析：亮度/饱和度曲线、硬切点、静音段、音量 | `--fps 2` `--scene-threshold 0.3` `--out report.json` |
| `overlay <video>` | 把图片叠到视频上 | `--image logo.png` `--x 40 --y 40 --width 220 --opacity .9 --start 1 --end 6` 或 `--spec spec.json` `--out` |
| `image <pic>` | 图片缩放/裁剪/旋转/转格式 | `--width` `--height` `--crop 1280:720` `--rotate 90` `--format jpeg` `--quality 92` `--out` |
| `clip <video>` | 把视频抽成**可回放的帧序列**（场景里当背景图逐帧播放，比 seek `<video>` 快约 3 倍） | `--fps 24` `--width 1280` `--start` `--duration` `--out dir` |

**机器可读输出**：stdout 最后一行是结果 JSON；加 `--progress-json` 后 stderr 每帧输出
`@@PROGRESS {"written":..,"total":..,"fps":..,"etaMs":..}`，CI 与非 DSH 的 agent 都靠这两条交互。
环境变量：`DSH_CHROME_PATH`、`DSH_FFMPEG_PATH`、`DSH_STUDIO_DEBUG=1`（打印 `[studio]` 调试行）。

### 4.2 `lib/` —— 引擎内部（被 CLI 与插件共用）

| 文件 | 职责 |
| --- | --- |
| `lib/cdp.mjs` | 零依赖 DevTools 协议客户端 + 无头 Chrome 启动/关闭/截图 |
| `lib/project.mjs` | 项目解析、时间线规划、Chrome/ffmpeg 发现（显式参数 → `DSH_*_PATH` → 常见路径 → PATH） |
| `lib/render.mjs` | 逐帧渲染循环、ffmpeg `image2pipe` 管道、音频合成、混流、静帧、图片导入、失败自动重试 |
| `lib/media.mjs` | ffprobe/ffmpeg 封装：探测、抽帧、联系表、逐帧分析、叠图、图片处理 |
| `lib/clip.mjs` | 视频 → 可播放帧序列（`__avgPlayClip` / `__avgClipFrame`） |

`assets/scene-harness.js` 注入场景页，提供 `window.__avgSeek(ms, seconds)`、`__avgSeekVideo(...)`（精确 seek
`<video>`）、`__avgFlush()`；`assets/audio-kit.js` 是音效工具箱 `window.__avgKit(ctx, info)`。

### 4.3 `scripts/` —— 构建与验证

| 脚本 | 作用 | 什么时候用 |
| --- | --- | --- |
| `scripts/sync-engine.mjs` | 把根目录 `bin/ lib/ assets/ examples/` 复制成插件包的 `engine/`（自动跳过 `out/`、`.render/`、`*.mp4|wav`） | 改完引擎后、打包前 |
| `scripts/build.mjs` | 完整构建：同步引擎 → `node --check` 三个入口 → `npm pack --dry-run` 预览发布内容 | 发布前 |
| `scripts/verify-package.mjs` | 真实试装：解开 tarball → 链接 profile 依赖 → import 入口 → `apply(ctx)` → 断言 13 个工具注册 | 改插件代码后 |
| `cordis/export-from-session.mjs` | 从 DSH 会话日志导出动态插件源码快照（`cordis/plugin.*.js`） | 维护动态插件版本时 |
| `cordis/check-portability.mjs` | 可移植性审计：确认引擎零 npm 依赖、无 DSH 专用调用 | 提交前 |

```bash
node scripts/sync-engine.mjs      # 生成包内引擎
node scripts/build.mjs            # 同步 + 语法检查 + 打包预览
npm pack ./packages/dsh-html-video-studio
node scripts/verify-package.mjs   # 试装验证（需要本机 DSH profile 的 node_modules）
node cordis/check-portability.mjs
```

### 4.4 `install-agents.cmd` / `install-agents.sh` —— 一键装给别的 agent

把 `SKILL.md` 链接（无权限时复制）到 `~/.claude/skills/html-video-studio/SKILL.md`，并确认仓库根
`AGENTS.md` 存在。Windows 双击 `install-agents.cmd`，macOS/Linux 跑 `bash install-agents.sh`。

### 4.5 `cordis/` —— 动态插件版本（可选）

`cordis/plugin.host.js` + `cordis/plugin.client.js` 是可直接交给 DSH 的 `cordis_define` 运行的动态插件源码，
适合临时试用；长期使用请装 5 节的正规插件包。安装说明见 `cordis/INSTALL.md` 与照抄版 `cordis/INSTALL-PROMPT.txt`。

---

## 5. DeepSeek Harness：插件编译与安装

插件包在 `packages/dsh-html-video-studio`，提供 **13 个工具 + 会话面板**，并**自带引擎副本**
（`engine/`）——安装后不依赖本仓库路径。

### 5.1 编译（打包）

```bash
# 1) 生成包内引擎副本（engine/ 是构建产物，不进 git）
node scripts/sync-engine.mjs

# 2) 语法检查 + 发布内容预览
node scripts/build.mjs

# 3) 打 tarball
npm pack ./packages/dsh-html-video-studio     # → dsh-html-video-studio-0.1.0.tgz

# 4) 试装验证：解包、链接依赖、调用 apply()、断言 13 个工具
node scripts/verify-package.mjs
```

包内没有编译期依赖（源码就是 ESM，DSH 直接加载），所以"编译"= 同步引擎 + 语法检查 + 打包。
`packages/dsh-html-video-studio/lib/client.js` 是浏览器半部，按 DSH 客户端模块契约导出 `name/inject/apply`。

### 5.2 安装

```sh
# 从本地 tarball（现在就能用）
dsh plugin --profile web add ./dsh-html-video-studio-0.1.0.tgz

# 发布到 npm 之后
dsh plugin --profile web add @dsh/html-video-studio

# 卸载
dsh plugin --profile web remove @dsh/html-video-studio
```

装完**重启 profile**，插件随 Host 加载。

### 5.3 装好后有什么

| 工具 | 用途 |
| --- | --- |
| `video_studio_info` | 环境（Chrome/ffmpeg）、引擎目录、项目时间线、上次结果与进度 |
| `video_render` | 渲染整片（后台进程；`waitMs` 控制等待，超时返回 running 再轮询） |
| `video_studio_job` | 渲染进度 / 结果 / 错误 |
| `video_frame` | 导出某一秒的画面 PNG |
| `video_review` | 渲染多帧交给视觉模型点评（无视觉模型时只返回路径） |
| `video_import_image` | 把图片导入项目 `assets/` |
| `media_probe` | ffprobe 探测视频/图片 |
| `media_frames` | 抽帧（按 fps 或指定时间） |
| `media_analyze` | 逐帧分析；`vision:true` 额外生成联系表让视觉模型读片 |
| `media_overlay` | 图片叠到视频（位置/宽度/透明度/时间窗） |
| `media_image` | 图片缩放/裁剪/旋转/转格式 |
| `media_review` | 任意图片交给视觉模型 |
| `media_clip_frames` | 把视频抽成帧序列供场景"播放" |

会话面板（Client 半部）提供：场景 tab、iframe 实时预览、时间轴播放、渲染按钮与进度、输出信息、
导出当前帧、媒体工具入口。

### 5.4 配置

| 变量 | 作用 |
| --- | --- |
| `DSH_STUDIO_DIR` | 覆盖引擎目录（默认用包内 `engine/`；必须含 `bin/render.mjs`） |
| `DSH_CHROME_PATH` / `DSH_FFMPEG_PATH` | 指定浏览器 / ffmpeg |
| `DSH_STUDIO_DEBUG=1` | 引擎打印 `[studio]` 调试行 |

`video_studio_info().engineDir` 与面板第一行会显示实际使用的引擎目录，便于确认。

### 5.5 用动态插件临时试用（不打包）

把 `cordis/plugin.host.js` 与 `cordis/plugin.client.js` 的内容作为 `code.host` / `code.client` 交给 DSH 的
`cordis_define`，再 `cordis_run`。仅当前进程有效，重启即失，适合调试；正式请用 5.1–5.2。

---

## 6. Claude Code / Cursor / Codex 等其它 agent

Claude Code 的 **Skill** 就是一个带 YAML frontmatter 的 `SKILL.md`——本仓库根的 `SKILL.md` 已经是该格式，
放对位置即可，不用改写。

```bash
# Windows（或双击）
install-agents.cmd
# macOS / Linux
bash install-agents.sh
```

之后在 Claude Code 里输入 `/skills`，应看到 `html-video-studio`；直接说
「用 html-video-studio 渲染 examples/avg-demo/tiny.json」即可。

**各工具落点对照表**

| 工具 | 放哪 | 生效范围 |
| --- | --- | --- |
| Claude Code 用户级 | `~/.claude/skills/html-video-studio/SKILL.md`（安装脚本已处理） | 所有项目 |
| Claude Code 项目级 | `<项目>/.claude/skills/html-video-studio/SKILL.md` | 仅该项目 |
| Claude Code 目录规则 | `<项目>/AGENTS.md`（本仓库已内置）或 `CLAUDE.md` 写 `@AGENTS.md` | 在该目录打开时 |
| Cursor | `.cursor/rules/html-video-studio.mdc`（模板：`agents/cursor/`） | 该项目 |
| Codex / 其它 CLI | 仓库根 `AGENTS.md`（已内置，自动读取） | 该目录 |
| 任意 agent 一次性 | 贴 `agents/claude-code/html-video-studio.md` 的内容 | 本次对话 |

**给 agent 的开场指令**（复制即用）：

```text
先读 <studio>/SKILL.md（也可看 USAGE.md）。然后：
1) node <studio>/bin/render.mjs check —— 必须 "ok": true
2) node <studio>/bin/render.mjs render examples/avg-demo/tiny.json —— 确认能出片
3) 按我说的主题做一条视频：先出静帧给我看，再全量渲染
```

> 其它 agent 没有 DSH 的工具，但引擎就是命令行：**会不会用取决于它能不能执行命令**。
> 详细的工具差异见 `PORTABILITY.md`。

---

## 7. 用 AI 做视频：提示词模板

完整提示词库在 **`prompts/PROMPTS.md`**（10 套）。三条最常用的：

**做新视频**

```text
用 html-video-studio 做一条 8 秒、1280x720、30fps 的成片，主题「深夜电台」。
分镜：0–4s 城市夜景+光斑，4–8s 标题卡「星之旅店」。
音效：低频 pad 铺底 + 4s 转场 whoosh + 4.2s chime，结尾淡出。
先出 3 张静帧给我看，再全量渲染，汇报路径/大小/耗时。
```

**包装现成视频**

```text
把 <视频路径> 重新包装成 8 秒成片：先 probe 看参数；把 logo.png 导入 assets；
场景里用 <video> 当底板（__avgSeekVideo 精确 seek），右下角叠画中画、左侧加标题、重做音效；
先出 3 帧确认对位，再全量渲染。
```

**逐帧分析**

```text
分析 <视频路径>：analyze --fps 2 拿亮度曲线、硬切点、静音段、音量；需要画面解读就抽帧交给视觉模型。
最后给我中文报告：时间轴发生了什么、几个镜头、有没有空帧或突兀跳变、音频问题、可执行的修改建议。
```

---

## 8. 参考：音效 API 与场景约定

**音效 kit**（`assets/audio-kit.js`，离线渲染，所有时间以秒为单位、绝对时间轴）：

| 方法 | 用途 |
| --- | --- |
| `kit.tone({freq,to,start,dur,gain,type,attack,release,pan,filter,wet})` | 振荡器 + ADSR，`to` 做滑音 |
| `kit.noise({start,dur,type,freq,to,q,gain,pan,wet})` | 滤波噪声（撞击、风、上升音） |
| `kit.kick/snare/hat({start,gain,...})` | 鼓组 |
| `kit.bell({freq,start,dur,gain,ratio,index,pan,wet})` | FM 铃音 |
| `kit.chime({notes,start,step,dur,gain})` | 琶音铃声 |
| `kit.pad({chord,start,dur,gain,cutoff,open,type,wet})` | 滤波铺底 |
| `kit.whoosh({start,dur,from,to,gain,q})` | 转场扫频 |
| `kit.impact({start,gain,low})` | 低频重击 |
| `kit.blip({freq,start,dur,gain})` | UI 点击 |
| `kit.typing({start,count,step,gain})` | 打字音（种子随机） |
| `kit.seq({notes,start,step,dur,type,gain})` | 步进旋律 |
| `kit.lfo({rate,depth,target})` | 调制任意 AudioParam |
| `kit.fadeMaster({in,out})` | 整条时间轴淡入淡出 |
| `kit.hz('A4')` | 音名 → 频率 |
| `kit.send(node, wet)` / `kit.master` / `kit.rng()` | 混响发送 / 主总线 / 种子随机 |

**场景约定**

- 每帧渲染器都会调用 `window.__seek(seconds)`，随后**暂停并 seek 所有 CSS/Web 动画**到该时刻 → 帧精确。
- 不要用 `Date.now()`、无种子 `Math.random()`、CSS `transition`（不可 seek）；用 `@keyframes` 与 `window.__seek`。
- 场景内引用素材用相对**场景文件所在目录**的路径（`../assets/x.png`）；`import` 子命令会返回可照抄的引用。
- 把 `<video>` 当底板时用 `window.__avgSeekVideo('#bg', seconds)`，渲染器会 `await __avgFlush()` 等解码完成。

---

## 9. 常见问题

| 现象 | 处理 |
| --- | --- |
| `check` 报 `ffmpeg: null` | 装 ffmpeg 并加入 PATH，或设 `DSH_FFMPEG_PATH` |
| `check` 报 `chrome: null` | 装 Chrome/Edge，或设 `DSH_CHROME_PATH` |
| 渲染偶发卡住 | 引擎会自动重开浏览器重试一次；仍失败先 `Get-Process chrome \| Stop-Process -Force` 清残留再跑 |
| 画面很慢 | 避免 `backdrop-filter`、大面积模糊、几百个动画元素；草稿降 `--workers 1` + 小分辨率 |
| 图片没显示 | 路径要相对场景文件（`../assets/x.png`）；先用 `frame --at N` 出单帧确认 |
| 视觉点评没结果 | 部署里没配支持图像输入的模型 → 只返回图片路径，交给能看图的 agent 或人 |
| DSH 插件面板没出现 | Host 工具应已可用（`video_studio_info`）；面板问题把 profile 日志发我，按报错修 |

性能参考（2 核笔记本）：720p/30fps 纯 HTML ≈ 0.18 秒/帧（8.5 秒 ≈ 47 秒）；视频当底板 ≈ 0.54 秒/帧。

---

## 10. 仓库结构与构建产物

```
.
├─ bin/render.mjs              CLI（全部子命令上面 §4.1）
├─ lib/                        cdp / project / render / media / clip
├─ assets/                     scene-harness.js（seek 协议）、audio-kit.js（音效）
├─ examples/                   avg-demo（AVG 成片）、image-demo、video-in-scene
├─ prompts/                    提示词库 + 项目/场景模板
├─ packages/dsh-html-video-studio/
│  ├─ lib/index.js             Host 半部：13 个工具
│  ├─ lib/client.js            Client 半部：会话面板
│  ├─ plugins.mjs              DSH 装载入口
│  ├─ test/smoke.mjs           包内引擎的端到端冒烟
│  └─ engine/                  ★ 构建产物（git 忽略）
├─ scripts/                    sync-engine / build / verify-package
├─ cordis/                     动态插件源码 + 安装说明 + 会话导出脚本
├─ agents/                     Claude Code 技能、Cursor 规则、其它 agent 入口
├─ SKILL.md  USAGE.md  AGENTS.md  PORTABILITY.md  README.md
└─ install-agents.cmd / .sh
```

**哪些是可自行生成的（不在 git 里）**

| 产物 | 怎么生成 | 为什么删 |
| --- | --- | --- |
| `packages/dsh-html-video-studio/engine/` | `node scripts/sync-engine.mjs` | 引擎副本，源在根目录 `bin/ lib/ assets/` |
| `*.tgz` | `npm pack ./packages/dsh-html-video-studio` | 安装包，随时可重打 |
| `out/`、`.render/`、`frames/` | 渲染/抽帧时生成 | 渲染结果与临时文件 |
| `examples/video-in-scene/assets/bg.mp4` | 见该目录的 `README.md`（用 avg-demo 示例生成后复制成 `bg.mp4`） | 1.7 MB 示例素材，可重新生成 |

克隆之后想把它们一次性全部生成回来：

```bash
node scripts/sync-engine.mjs                                        # 包内引擎副本
node bin/render.mjs render examples/avg-demo/tiny.json --no-audio   # 顺带产出示例视频
npm pack ./packages/dsh-html-video-studio                           # 插件 tarball
```

## License

MIT
