# html-video-studio

**完整文档、安装、编译、所有 agent 接入与脚本说明，全部整合在根目录 [README.md](README.md)。**

| 想做什么 | 看哪里 |
| --- | --- |
| 30 秒跑出第一支片 | [README §2](README.md#2-30-秒上手) |
| 项目结构（project.json + scenes/*.html） | [README §3](README.md#3-项目结构三个文件) |
| 每个 CLI 子命令、每个脚本的说明 | [README §4](README.md#4-脚本逐一说明) |
| DSH 插件：编译、打包、安装 | [README §5](README.md#5-deepseek-harness插件编译与安装) |
| Claude Code / Cursor / Codex 接入 | [README §6](README.md#6-claude-code--cursor--codex-等其它-agent) |
| 提示词模板（让 AI 做视频） | [README §7](README.md#7-用-ai-做视频提示词模板) · [prompts/PROMPTS.md](prompts/PROMPTS.md) |
| 音效 API、场景确定性约定 | [README §8](README.md#8-参考音效-api-与场景约定) |
| 常见问题 | [README §9](README.md#9-常见问题) |
| 哪些是构建产物、怎么生成 | [README §10](README.md#10-仓库结构与构建产物) |

```bash
node bin/render.mjs check                                # 环境自检
node bin/render.mjs render examples/avg-demo/tiny.json   # 15 秒出片
```

其它入口（都是上面 README 某节的细节版）：`SKILL.md`（AI 作业手册，已装到 `~/.dsh/skills/`）、
`AGENTS.md`（Codex 等自动读取）、`PORTABILITY.md`（换工具/非 DSH 时能做什么）、`cordis/`（动态插件版本）、
`agents/`（Claude Code / Cursor 技能落点）。

License: MIT
