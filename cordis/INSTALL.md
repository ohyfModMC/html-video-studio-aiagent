# 把 HTML/AVG 视频工作室装到 DSH 会话

> 总入口：根目录 [README.md](../README.md) §5（正规插件包 dsh plugin add）。
> 本文件只讲**动态插件**（临时试用）的挂载方式。

本文件只讲**插件**。想先学会用引擎，看上一级目录的 `USAGE.md`；
想快速照抄，看同目录的 `INSTALL-PROMPT.txt`。

> 命令与路径里的 `<studio>` = 你实际安放本文件夹的位置
> （Windows 例如 `D:\tools\html-video-studio`，macOS/Linux 例如 `~/tools/html-video-studio`）。
> 本仓库内部的所有路径都是相对自身的，**没有任何绝对路径依赖**。

插件 = 12 个模型工具 + 运行卡片里的面板，**只对当前 DSH 进程有效**。
引擎（`bin/ lib/ assets/`）和 skill（`SKILL.md`）是磁盘文件，跟插件无关，随时可用。

```
<studio>/
├─ USAGE.md                    ★ 使用说明书（人 + AI 通用）
├─ SKILL.md                    AI 作业手册（DSH 会从 ~/.dsh/skills/ 读取同名 skill）
├─ AGENTS.md                   其它 agent（Claude Code / Cursor / Codex）的入口规则
├─ PORTABILITY.md              不是创造模式 / 换其它工具时能做什么、缺什么
├─ bin/ lib/ assets/ examples/ prompts/    引擎
└─ cordis/
   ├─ INSTALL.md               本文件
   ├─ INSTALL-PROMPT.txt       可整段复制的提示词
   ├─ plugin.host.js           ★ Host 半部源码（函数体）
   ├─ plugin.client.js         ★ Client 半部源码（函数体）
   ├─ export-from-session.mjs  从会话日志刷新源码快照
   └─ check-portability.mjs    自检：引擎是否有 npm 依赖 / DSH 专用调用
```

## 一句话安装（推荐）

把整段发给目标会话：

```text
请读取 <studio>/cordis/INSTALL.md，按其中「手动安装」一节，
把 HTML/AVG 视频工作室插件装到当前会话并运行，然后调用 video_studio_info() 自检并汇报。
如果提示需要授权，请提醒我在运行卡片上点一次「允许」。
```

## 手动安装

1. 读 `cordis/plugin.host.js` 与 `cordis/plugin.client.js` 的**全部内容**
   （它们已经是函数体，不要再包一层 `function`）。

2. 定义 Package：

```js
cordis_define({
  plugin: { kind: 'new', idPrefix: 'hvidst' },
  name: 'HTML/AVG 视频工作室',
  purpose: '把 HTML/AVG 场景逐帧渲染成带音效的 MP4；处理已有视频/图片；视觉逐帧分析。',
  code: {
    host:   /* plugin.host.js 的全部内容 */,
    client: /* plugin.client.js 的全部内容 */,
  },
})
```

3. 激活（用返回的 pluginId / packageId）：

```js
cordis_run({ pluginId: 'hvidst-1', packageId: 'pkg-1', mode: 'run' })
```

4. 用户在运行卡片上点一次「允许」（单击=只授权当前版本，双击=后续版本免审批）。

5. 自检：

```js
video_studio_info()   // 应返回 env.ok:true、studioDir、项目时间线
media_probe({ input: '<studio>\\examples\\avg-demo\\out\\avg-demo.mp4' })
```

## 插件提供什么

**模型工具（12 个）**

- 渲染：`video_studio_info`、`video_render`、`video_studio_job`、`video_frame`
- 项目素材：`video_import_image`、`video_review`
- 媒体处理：`media_probe`、`media_frames`、`media_analyze`、`media_overlay`、`media_image`、`media_review`

**客户端 RPC**：`studio/state`、`studio/scenes`、`studio/render`、`studio/still`、`studio/import`、
`media/probe`、`media/analyze`、`media/sheet`、`media/review`

**面板**：运行卡片里的「HTML / AVG 视频工作室」——引擎目录、Chrome/ffmpeg 状态、场景 tab、
iframe 实时预览、时间轴播放、渲染进度、输出信息、导出当前帧、打开输出目录，
以及底部「已有视频 / 图片」一行（探测 / 逐帧分析 / 联系表 + 视觉点评）。

## 路径是怎么解析的（换目录 / 换机器）

引擎本身**零配置**：`bin/render.mjs` 用相对自身的 `../lib`、`../assets` 定位依赖；
把整个文件夹复制到任意位置，`node <新位置>/bin/render.mjs check` 通过即可。

插件侧需要告诉它引擎在哪，按以下顺序解析：

1. 环境变量 `DSH_STUDIO_DIR`（必须指向含 `bin/render.mjs` 的目录）
2. 从插件源码所在目录**向上查找** `bin/render.mjs`
3. 回落源码里写的默认路径（仅作最后兜底）

```powershell
$env:DSH_STUDIO_DIR  = 'D:\tools\html-video-studio'      # 换成你的位置
$env:DSH_CHROME_PATH = 'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe'
$env:DSH_FFMPEG_PATH = 'D:\ffmpeg\bin\ffmpeg.exe'
# 设完重启 DSH，插件进程才看得到这些变量
```

解析结果直接显示在面板第一行「引擎目录: …」，`video_studio_info()` 也会返回 `studioDir`。

也可以直接改 `plugin.host.js` 顶部的 `STUDIO_DIR` 常量（`NODE_CANDIDATES` 全找不到时会退回
`subprocess.resolveExecutable('node')`，PATH 里有 node 就不用动）。

Chrome / ffmpeg 的发现顺序（`lib/project.mjs`）：显式参数 → `DSH_CHROME_PATH` / `DSH_FFMPEG_PATH`
→ 常见安装路径 → 扫 `PATH` 里的 `ffmpeg`、`chrome`、`chromium`、`msedge`。

## 更新 / 卸载

- 改了源码：`cordis_define({ plugin: { kind: 'existing', pluginId: 'hvidst-1' }, ... })`
  再用 `cordis_run({ mode: 'update', packageId: <新包> })`。
- 临时停用：`cordis_stop({ pluginId: 'hvidst-1' })`（保留版本，可再 run）。
- 彻底移除：`cordis_undefine({ pluginId: 'hvidst-1' })`。

## 刷新源码快照

`plugin.host.js` / `plugin.client.js` 是**实际部署版本**的导出。在别的会话改过插件后：

```bash
node <studio>/cordis/export-from-session.mjs   # 读 $DSH_SESSION_JSONL，取最后一个版本写回这两个文件
```

脚本会解多帧 zstd、按函数体编译校验（`node:vm`），编译不过就不覆盖。

## 想要「重启也在」？

动态 Cordis 插件是进程内扩展，进程结束即消失。若需要随 DSH 启动常驻，得把它做成真正的插件包
并挂进 composition（agent preset）——那是另一条工程路径（打包 + 客户端 bundle + preset 行）。
引擎与 skill 不依赖它，随时可用。
