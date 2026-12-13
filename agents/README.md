# 让别的 agent（Claude Code / Cursor / Codex …）学会这套视频技能

> 总入口：根目录 [README.md](../README.md) §6。本文件是 Claude Code / Cursor / Codex 的细节版。

Claude Code 的 **Skill** = 一个带 YAML frontmatter 的 `SKILL.md`。本仓库根目录的 `SKILL.md`
已经是这个格式（`name` + `description`），所以只要把它放到 Claude Code 会读的位置即可，
**不用改写、不用打包**。

> 下文 `<studio>` = 本文件夹的实际路径（例如 `D:\tools\html-video-studio`）。
> 引擎零依赖，路径全部相对自身，放哪里都行。

---

## 一键安装

```powershell
cd <studio>
.\install-agents.cmd          # Windows
```

```bash
cd <studio>
bash install-agents.sh        # macOS / Linux / Git Bash
```

它会做两件事：

1. 把 `SKILL.md` 链接到 `~/.claude/skills/html-video-studio/SKILL.md`（Claude Code 的用户级技能）
2. 在本仓库根目录生成 `CLAUDE.md`（内容 `@AGENTS.md`），让 Claude Code 在该目录下自动读到规则

然后重开 Claude Code，执行 `/skills`，列表里应出现 `html-video-studio`。
用法：直接说「用 html-video-studio 渲染 …」，或输入 `/html-video-studio`。

---

## 手动安装（各工具对照表）

| 工具 | 把技能放哪 | 生效范围 |
| --- | --- | --- |
| **Claude Code（用户级，推荐）** | `~/.claude/skills/html-video-studio/SKILL.md` | 所有项目 |
| **Claude Code（项目级）** | `<项目>/.claude/skills/html-video-studio/SKILL.md` | 仅该项目 |
| **Claude Code（文件夹规则）** | `<项目>/CLAUDE.md` 里写 `@AGENTS.md` 或直接贴 `SKILL.md` | 在该目录打开时 |
| **Cursor** | `.cursor/rules/html-video-studio.mdc`（见 `agents/cursor/`） | 该项目 |
| **Cursor（旧版）** | `.cursorrules` 里贴 `SKILL.md` 内容 | 该项目 |
| **Codex / 其它 CLI agent** | 仓库根 `AGENTS.md`（已内置） | 该目录 |
| **任意 agent（一次性）** | 直接把 `agents/claude-code/html-video-studio.md` 的内容贴进对话 | 本次对话 |

`~` 展开：Windows = `%USERPROFILE%`（例如 `C:\Users\你的用户名`），macOS/Linux = `$HOME`。

Windows 用链接（改 SKILL.md 后自动生效）：

```powershell
mkdir "$env:USERPROFILE\.claude\skills\html-video-studio" -Force
New-Item -ItemType SymbolicLink `
  -Path "$env:USERPROFILE\.claude\skills\html-video-studio\SKILL.md" `
  -Target "<studio>\SKILL.md"
```

没有权限建链接就用复制（改完 SKILL.md 要再复制一次）：

```powershell
Copy-Item "<studio>\SKILL.md" "$env:USERPROFILE\.claude\skills\html-video-studio\SKILL.md" -Force
```

---

## 让 agent 真的会“用”

技能只负责“告诉它怎么做”。真正出片还要它能执行 `node` 命令——Claude Code / Cursor / Codex 都可以。
给它这段当开场：

```text
先读 <studio>/SKILL.md（也可看 USAGE.md）。然后：
1) node <studio>/bin/render.mjs check — 必须 "ok": true
2) node <studio>/bin/render.mjs render examples/avg-demo/tiny.json — 确认能出片
3) 按我说的主题做一条视频：先出静帧给我看，再全量渲染
```

### 常见坑

- **Claude Code 看不到技能**：确认文件名是大写 `SKILL.md`、frontmatter 有 `name` 与 `description`；
  在 Claude Code 里 `/skills` 也能诊断。项目级目录是 `.claude/skills/`（带点）。
- **路径**：文档里都写成 `<studio>`，在 agent 里请换成真实路径；引擎自身不依赖安装位置。
- **权限**：Claude Code 首次执行 `node ...` 会请求授权，允许即可。
- **没有视觉能力**：`frame`/`frames` 导出的 PNG 可以让 agent 用自身多模态能力看，或把路径交给人。
- **DSH 专属的东西用不上**：`video_render`、`media_analyze` 这些是 DSH 动态插件工具，其它工具用命令行等价物
  （见 `USAGE.md` 的常用命令表）。

---

## 目录说明

```
<studio>/
├─ SKILL.md                  ★ Claude Code 技能源文件（带 frontmatter）
├─ USAGE.md                  人 + AI 通用说明书
├─ AGENTS.md                 其它 agent 的目录入口规则
├─ PORTABILITY.md            不是创造模式 / 换工具时能做什么
├─ install-agents.cmd/.sh    一键装到 Claude Code（链接，不改引擎）
└─ agents/
   ├─ claude-code/           html-video-studio.md（= SKILL.md 的链接）、USAGE.md 链接
   ├─ cursor/                html-video-studio.mdc（Cursor 规则文件）
   └─ generic/               html-video-studio.md（任意 agent 可直接读）
```

`agents/` 里的 `.md` 是指向根目录 `SKILL.md` 的符号链接，**改一处、处处同步**；
如果你的文件系统不支持链接，安装脚本会自动退化为复制。
