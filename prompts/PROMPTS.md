# 提示词库 · html-video-studio

> 总入口：根目录 [README.md](../README.md) §7。

把下面任意一段整段发给 AI（本机已装 `html-video-studio` skill，且会话里挂载了 `video_*` 工具）。
`{花括号}` 是你要替换的变量，删掉不用的行即可。

---

## 0. 最小可用（先要一个能跑的成片）

```text
用 html-video-studio 给我做一段 {8} 秒、1280x720、30fps 的 MP4：
主题「{深夜电台里的城市」}，画面用纯 HTML/CSS（渐变、光斑、几何形，不要外部图片），
两段场景：前段氛围 + 后段标题卡；音效直接用 audio-kit 写代码合成（要有环境铺底、转场 whoosh、标题落地 impact + 铃声）。
渲染到 <studio>\projects\{city-radio}\，播给我之前先用 video_review 看一下第 2 秒和第 6 秒。
```

---

## 1. 端到端成片（最常用）

```text
请用 html-video-studio 做一条完整成片。

主题：{一句话主题}
时长：{12} 秒，分辨率 {1920x1080}，fps {30}
风格：{赛博/水彩/日式 AVG/极简科技/复古 CRT}；色彩 {主色 + 辅色}；字体感觉 {无衬线/衬线}
分镜（严格按顺序，可微调）：
  1) {0–4s} {画面描述：场景、主体动作、转场}
  2) {4–8s} {画面描述}
  3) {8–12s} {标题卡：主标题 + 副标题 + 收尾淡出}
音效设计：
  底噪/氛围 {如：低频 pad + 风声}；节奏点 {如：第 4 秒 whoosh、第 8 秒 impact+chime}；
  细节 {如：文字逐字出现的打字音}；整体 {渐变入、结尾 1 秒淡出}，不要削波。
流程：
  1. 在 <studio>\projects\{项目名}\ 建 project.json + scenes/*.html
  2. 先 render 单帧（前/中/后各一）→ video_review 看构图与文字可读性，有问题就改
  3. 再全量视频渲染，汇报：路径、大小、帧数、帧率、耗时
```

---

## 2. AVG / 视觉小说对话场景

```text
用 html-video-studio 做一段 AVG 对话演出，{6} 秒，1280x720，30fps。

角色：{旅人} 对 {少女} 说；台词：
  「{第一句台词}」
  「{第二句台词}」
画面：{夜景 + 星空 + 远山剪影 + 角色剪影}；对话框在底部，说话人名牌左侧带强调条，
  台词逐字出现（每秒 {24} 字），结尾光标闪烁。
要求：
- 台词进度必须由 window.__seek(seconds) 驱动，保证逐帧可复现（禁止 Date.now / 无种子随机）
- 星空闪烁、呼吸式浮动用 @keyframes，渲染器会自动暂停并 seek
- 音效：环境 pad + 第二句出现时 blip + 打字 clicks（kit.typing），结尾淡出
- 交付前用 video_review 检查：台词是否截断、对话框是否压到角色、文字对比度
```

---

## 3. 片头标题卡 / 产品 Slogan 卡

```text
用 html-video-studio 做一张 {3.5} 秒片头标题卡，{1920x1080}，30fps。
主标题「{星之旅店}」，副标题「{ASTRAL INN}」，品牌色 {#7c5cff → #41d1ff}。
动效：光晕扩散 → 标题从缩放 0.96 弹入 → 水平光线拉开 → 尘埃上浮 → 白闪收尾。
音效：impact（落地）+ 上升 chime（五声音阶）+ 高频 sparkle 尾音，结尾 0.6s 淡出。
先 render 第 1.2 秒单帧给我看，再用 video_review 判断标题是否够醒目、有无溢出画面。
```

---

## 4. 只做音效程序（不渲染画面）

```text
不要动画面，只给 {<studio>\projects\xxx\project.json} 写 audio.code：
时长 {8.5}s，44.1kHz 立体声。
要 {暗色悬疑} 氛围：低频 pad（110/164.81/220）+ 过滤噪声风；
{3.4}s 处一声 {bell} 提示；{5.0}s 转场 whoosh（300→4200Hz）；
{5.82}s impact + 五音 chime 上行；结尾 1s fadeMaster。
用 kit 的种子随机，保证两次渲染一致；不要削波（master 前有 limiter，也别堆到 >0.9）。
渲染 wav：node bin/render.mjs audio <project> --out out/audio.wav，然后把 peak/mean 音量报给我。
```

---

## 5. 视觉评审 + 自动修图（迭代循环）

```text
对 {项目路径} 做一轮「看帧 → 修 → 再看」的迭代：
1. video_frame 取 {1.0s, 3.5s, 6.2s} 三帧
2. 用 video_review 让视觉模型评审：构图、文字可读性、颜色、是否有元素被裁切/叠住/错位
3. 按评审意见直接改 HTML/CSS（只改真正的问题，别重写风格）
4. 重新 render 这三帧 → 再 review 一次，确认问题消失
5. 报告每轮改了什么、视觉模型给的关键结论（原文引用 1–2 句）
最后再全量渲染。
```

---

## 6. 图片 → 视频（导入素材当画面）

```text
用 html-video-studio 把这几张图做成 {6} 秒视频：{C:\pics\a.png}、{C:\pics\b.png}
1. video_import_image 导入到项目 {xxx}（它会返回 sceneSnippet，注意是 ../assets/xxx.png 形式）
2. 每张图一个场景：Ken Burns 缓慢推近 + 上下渐变遮罩 + 标题文字淡入
3. 场景之间做 {0.4s} 黑场淡入淡出（各自 keyframes，不依赖 transition）
4. 音效：换景 whoosh + 低频 pad 铺底，结尾淡出
5. 先出三帧静帧让我确认图片真的加载出来了（生成空背景是最常见的坑）
```

---

## 7. 改一条已有视频（最小改动）

```text
项目 {路径} 已经能出片。只改这几处，别的不要动：
- 把 {第 2 段场景} 的时长为 {4.5}s
- 主标题字体加大到 {84px}，字距 {0.2em}
- {第 5 秒} 加一次 {转场 whoosh + impact}
改完只渲染 3 帧（第 1/3/5 秒）看效果，确认后再全量渲染。
```

---

## 8. 批量出多个版本（同一脚本换皮肤）

```text
用 html-video-studio 用同一套分镜出 {3} 个版本，只换配色与音效情绪：
A {冷蓝科技 / 电子 pad}、B {暖橙治愈 / 木吉他式拨弦}、C {黑白极简 / 纯 sine 音}
每个版本独立项目目录 projects/{name}-a|b|c，分辨率 {1280x720}，时长 {6}s。
三份都渲染完，汇报三份的路径、大小、耗时，并各抽一张静帧用 video_review 对比风格。
```

---

## 9. 拿现成视频当底板，往上叠图片 / 文字 / 新音效

```text
这段素材：{G:\clips\raw.mp4}，请用 html-video-studio 重新包装成 8 秒成片。
1. 先 media_probe 看清时长/分辨率/fps
2. 用 render.mjs import 或 video_import_image 把 {logo.png}、{shot.png} 放进项目 assets/
3. 场景里用 <video id="bg" src="../assets/raw.mp4"> 当背景，__seek 里调 window.__avgSeekVideo('#bg', seconds)
4. 背景上叠：右下角画中画（assets/shot.png，26% 宽，圆角+边框+淡入动效）、
   左侧标题「{主标题}」+ 副标题、底部一条渐变遮罩
5. 音效重做：低频 pad 铺底 + 转场 whoosh + 落地 impact，结尾淡出
6. 先 render 3 张静帧（0.5/3/6.5 秒）确认视频底图与叠加都对位，再全量渲染
```

> 只要叠图不需要重排文字时，也可以直接 `media_overlay`：
> base=原视频，overlays=[{path, x, y, width, opacity, start, end}]，输出新 mp4（原音轨保留）。

---

## 10. 逐帧分析一段视频（技术 + 视觉）

```text
分析这段视频：{G:\clips\raw.mp4}
1. media_analyze（fps 2）：拿到逐帧亮度/饱和度时间线、硬切点、静音段、音量
2. 再 media_analyze（vision=true）：生成 4×3 联系表让视觉模型逐格读片
3. 输出一份中文报告：
   - 时间轴：每 1~2 秒发生了什么（结合亮度曲线 + 视觉描述）
   - 结构：几个镜头、硬切在哪、有没有空帧/破损帧/突兀跳变
   - 音频：静音段、爆音风险（max 接近 0dB）、整体响度
   - 问题清单：可执行的修改建议（例如“第 5.8 秒硬切前缺少转场”、“第 6 秒亮度突增 59”）
```

单帧想让我看就直接 `media_frames` 抽帧 + `media_review`，或用 `video_frame` 出静帧。

---

## 附：让提示词更稳的三条约定

1. **写清时长 / 分辨率 / fps** —— 三者决定帧数与耗时（720p ≈ 0.2s/帧，1080p 约 2.2 倍）。
2. **台词/数字/标题要给出原文**，别让模型自己编；需要「逐字出现」时写明每秒字数与由 `__seek` 驱动。
3. **要求先静帧+评审再全量渲染** —— 单帧几秒钟，全量成片几十秒到几分钟，先看再渲最省时间。
