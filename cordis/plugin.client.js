const CSS = `.hvs{display:flex;flex-direction:column;gap:10px;font:13px/1.5 ui-sans-serif,system-ui,'Microsoft YaHei',sans-serif;color:inherit;width:100%;max-width:860px}
.hvs-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.hvs-title{font-weight:650;font-size:14px;letter-spacing:.01em}
.hvs-chip{font-size:11px;padding:1px 7px;border-radius:999px;border:1px solid color-mix(in srgb,currentColor 22%,transparent);opacity:.8}
.hvs-chip.ok{color:#22c55e;border-color:rgba(34,197,94,.45);opacity:1}
.hvs-chip.bad{color:#ef4444;border-color:rgba(239,68,68,.45);opacity:1}
.hvs-tabs{display:flex;gap:6px;flex-wrap:wrap}
.hvs-tab{font-size:12px;padding:3px 10px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:transparent;color:inherit;cursor:pointer}
.hvs-tab.on{background:color-mix(in srgb,currentColor 14%,transparent);border-color:color-mix(in srgb,currentColor 42%,transparent);font-weight:650}
.hvs-stage{position:relative;width:100%;aspect-ratio:16/9;background:#05060a;border-radius:10px;overflow:hidden;border:1px solid color-mix(in srgb,currentColor 16%,transparent)}
.hvs-stage iframe{position:absolute;inset:0;width:100%;height:100%;border:0;display:block;background:#05060a}
.hvs-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.hvs-range{flex:1;min-width:140px;accent-color:#3b82f6}
.hvs-mono{font-family:ui-monospace,Consolas,monospace;font-size:11px;opacity:.82;word-break:break-all}
.hvs-btn{font-size:12px;padding:5px 12px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:color-mix(in srgb,currentColor 8%,transparent);color:inherit;cursor:pointer}
.hvs-btn:disabled{opacity:.45;cursor:default}
.hvs-btn.primary{background:#3b82f6;border-color:#3b82f6;color:#fff;font-weight:650}
.hvs-bar{position:relative;height:6px;border-radius:999px;background:color-mix(in srgb,currentColor 14%,transparent);overflow:hidden}
.hvs-bar>i{position:absolute;inset:0 auto 0 0;background:linear-gradient(90deg,#3b82f6,#22d3ee);transition:width .18s}
.hvs-note{font-size:11px;opacity:.6}
.hvs-err{font-size:12px;color:#ef4444;white-space:pre-wrap}
.hvs-out{border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:10px;padding:8px 10px;display:flex;flex-direction:column;gap:4px}
.hvs-media{border-top:1px dashed color-mix(in srgb,currentColor 18%,transparent);padding-top:10px;display:flex;flex-direction:column;gap:8px}
.hvs-input{flex:1;min-width:200px;font:12px ui-monospace,Consolas,monospace;padding:5px 8px;border-radius:8px;color:inherit;background:color-mix(in srgb,currentColor 6%,transparent);border:1px solid color-mix(in srgb,currentColor 22%,transparent)}
.hvs-pre{font:11px/1.45 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto;background:color-mix(in srgb,currentColor 5%,transparent);border-radius:8px;padding:8px}`

styles.insert(CSS)

const fmtTime = (value) => {
  const total = Math.max(0, Number(value) || 0)
  const minutes = Math.floor(total / 60)
  const seconds = total - minutes * 60
  return minutes + ':' + (seconds < 10 ? '0' : '') + seconds.toFixed(1)
}

const fmtMB = (bytes) => {
  const value = Number(bytes) || 0
  if (value < 1024) return value + ' B'
  if (value < 1024 * 1024) return (value / 1024).toFixed(0) + ' KB'
  return (value / 1024 / 1024).toFixed(2) + ' MB'
}

return {
  inject: ['timer'],
  apply(ctx) {
    const slots = ctx.get('slots')
    if (slots === undefined) return

    function Studio() {
      const [info, setInfo] = React.useState(null)
      const [scenes, setScenes] = React.useState(null)
      const [sceneIdx, setSceneIdx] = React.useState(0)
      const [local, setLocal] = React.useState(0)
      const [playing, setPlaying] = React.useState(false)
      const [runtime, setRuntime] = React.useState({ running: false, progress: null, last: null, error: null, studioDir: null })
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [workers, setWorkers] = React.useState(0)
      const [frameNote, setFrameNote] = React.useState(null)
      const [mediaPath, setMediaPath] = React.useState('')
      const [mediaBusy, setMediaBusy] = React.useState(null)
      const [mediaReport, setMediaReport] = React.useState(null)
      const iframeRef = React.useRef(null)
      const tickRef = React.useRef(0)
      const runningRef = React.useRef(false)

      React.useEffect(() => {
        let alive = true
        host.call('studio/state', {}).then((snapshot) => {
          if (!alive) return
          if (snapshot.ok) {
            setInfo({ env: snapshot.env, project: snapshot.project, studioDir: snapshot.studioDir })
            setRuntime({ running: snapshot.running, progress: snapshot.progress, last: snapshot.last, error: snapshot.error, studioDir: snapshot.studioDir })
            runningRef.current = snapshot.running
          } else {
            setError(snapshot.error || '无法读取工作室状态')
          }
        }).catch((failure) => {
          if (alive) setError(String((failure && failure.message) || failure))
        })
        host.call('studio/scenes').then((payload) => {
          if (alive) setScenes(payload)
        }).catch((failure) => {
          if (alive) setError(String((failure && failure.message) || failure))
        })
        return () => { alive = false }
      }, [])

      React.useEffect(() => {
        let alive = true
        let dispose = null
        const poll = () => {
          host.call('studio/state', {}).then((snapshot) => {
            if (!alive || !snapshot.ok) return
            setRuntime({ running: snapshot.running, progress: snapshot.progress, last: snapshot.last, error: snapshot.error, studioDir: snapshot.studioDir })
            runningRef.current = snapshot.running
          }).catch(() => {})
          dispose = ctx.timeout(poll, runningRef.current ? 500 : 1800)
        }
        dispose = ctx.timeout(poll, 1800)
        return () => {
          alive = false
          if (dispose) dispose()
        }
      }, [])

      const sceneList = (scenes && scenes.scenes) || []
      const scene = sceneList[sceneIdx] || null
      const duration = scene ? Number(scene.duration) || 1 : 1
      const sceneStart = sceneList.slice(0, sceneIdx).reduce((sum, item) => sum + (Number(item.duration) || 0), 0)

      const seek = (seconds) => {
        const frame = iframeRef.current
        if (!frame) return
        const win = frame.contentWindow
        if (!win || typeof win.__avgSeek !== 'function') return
        try {
          win.__avgSeek(Math.round(seconds * 1000), seconds)
        } catch {
          /* preview only */
        }
      }

      React.useEffect(() => {
        seek(local)
      }, [local, sceneIdx, sceneList.length])

      React.useEffect(() => {
        if (!playing) return
        tickRef.current = performance.now()
        const dispose = ctx.interval(() => {
          const stamp = performance.now()
          const delta = (stamp - tickRef.current) / 1000
          tickRef.current = stamp
          setLocal((previous) => {
            const next = previous + delta
            return next >= duration ? 0 : next
          })
        }, 33)
        return dispose
      }, [playing, duration])

      const doc = React.useMemo(() => {
        if (!scenes || !scenes.scenes || !scenes.scenes[sceneIdx]) return '<!doctype html><html><body style="background:#05060a"></body></html>'
        const html = scenes.scenes[sceneIdx].html || ''
        const inject = '<script>' + (scenes.harness || '') + '</script>'
        if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => match + inject)
        return inject + html
      }, [scenes, sceneIdx])

      const onIframeLoad = () => {
        const frame = iframeRef.current
        if (!frame) return
        try {
          if (frame.contentWindow && typeof frame.contentWindow.__avgSeek === 'function') frame.contentWindow.__avgSeek(Math.round(local * 1000), local)
        } catch {
          /* ignore */
        }
      }

      const startRender = async () => {
        setError(null)
        setBusy(true)
        try {
          const result = await host.call('studio/render', { workers: workers > 0 ? workers : undefined })
          if (!result.ok) setError(result.status === 'running' ? '已有渲染任务在运行' : (result.error || '渲染启动失败'))
          else runningRef.current = true
        } catch (failure) {
          setError(String((failure && failure.message) || failure))
        } finally {
          setBusy(false)
        }
      }

      const exportFrame = async () => {
        setError(null)
        try {
          const result = await host.call('studio/still', { at: Number((sceneStart + local).toFixed(3)) })
          setFrameNote(result.out || '已导出')
        } catch (failure) {
          setError(String((failure && failure.message) || failure))
        }
      }

      const runMedia = async (kind) => {
        const input = mediaPath.trim()
        if (input.length === 0) {
          setMediaReport({ title: '需要先填写视频/图片路径', detail: '' })
          return
        }
        setError(null)
        setMediaBusy(kind)
        setMediaReport(null)
        try {
          if (kind === 'probe') {
            const result = await host.call('media/probe', { input: input })
            setMediaReport({ title: '媒体探测', detail: JSON.stringify(result, null, 2) })
          } else if (kind === 'analyze') {
            const result = await host.call('media/analyze', { input: input, fps: 2 })
            if (result.ok === false) {
              setMediaReport({ title: '分析失败', detail: String(result.error || '') })
            } else {
              const summary = result.summary || {}
              const cuts = (result.cuts || []).map((cut) => cut.t.toFixed(2) + 's').join(', ') || '无'
              const silence = (result.silence || []).map((span) => span.start.toFixed(2) + 's -> ' + (span.end === null ? '…' : span.end.toFixed(2) + 's')).join(', ') || '无'
              const detail = [
                '结论: ' + String(summary.verdict || ''),
                '时长 / 分辨率: ' + result.duration + 's  ' + String(result.resolution || ''),
                '亮度均值: ' + summary.avgLuma + '   帧间亮度变化: ' + summary.lumaDeltaAvg,
                '最亮: ' + (summary.brightest ? summary.brightest.t + 's (' + summary.brightest.luma + ')' : '-') + '   最暗: ' + (summary.darkest ? summary.darkest.t + 's (' + summary.darkest.luma + ')' : '-'),
                '硬切点: ' + cuts,
                '静音段: ' + silence,
                '音量: mean ' + String(result.volume ? result.volume.meanDb : '-') + ' dB / max ' + String(result.volume ? result.volume.maxDb : '-') + ' dB',
                '采样点: ' + (result.samples || []).length + ' 个 (' + result.sampleFps + '/s)',
              ].join('\n')
              setMediaReport({ title: '逐帧分析', detail: detail })
            }
          } else if (kind === 'sheet') {
            const sheet = await host.call('media/sheet', { input: input })
            if (sheet.ok === false) {
              setMediaReport({ title: '联系表失败', detail: String(sheet.error || '') })
            } else {
              setMediaBusy('vision')
              const vision = await host.call('media/review', { images: [sheet.out] })
              const text = vision.ok === false ? '视觉模型不可用: ' + String(vision.reason || vision.error || '') : String(vision.review || '(空)')
              setMediaReport({ title: '联系表 + 视觉点评', detail: sheet.out + '\n\n' + text })
            }
          }
        } catch (failure) {
          setMediaReport({ title: '失败', detail: String((failure && failure.message) || failure) })
        } finally {
          setMediaBusy(null)
        }
      }

      const openFolder = () => {
        const workspaces = ctx.get('workspaces')
        const target = runtime.last && runtime.last.out ? runtime.last.out : (info && info.project ? info.project.baseDir : (runtime.studioDir || null))
        if (workspaces !== undefined && target) workspaces.openPath(target).catch(() => {})
      }

      const env = (info && info.env) || null
      const project = info && info.project ? info.project : null
      const progress = runtime.progress || null
      const percent = progress && progress.total ? Math.min(100, (progress.written / progress.total) * 100) : 0
      const last = runtime.last || null

      const chips = []
      if (env) {
        chips.push(React.createElement('span', { key: 'chrome', className: 'hvs-chip ' + (env.chrome ? 'ok' : 'bad') }, env.chrome ? 'Chrome ✓' : 'Chrome ✗'))
        chips.push(React.createElement('span', { key: 'ffmpeg', className: 'hvs-chip ' + (env.ffmpeg ? 'ok' : 'bad') }, env.ffmpeg ? 'ffmpeg ✓' : 'ffmpeg ✗'))
      }
      if (project) {
        chips.push(React.createElement('span', { key: 'res', className: 'hvs-chip' }, project.width + '×' + project.height + ' · ' + project.fps + 'fps'))
        chips.push(React.createElement('span', { key: 'dur', className: 'hvs-chip' }, '时长 ' + fmtTime(project.totalDuration) + ' · ' + project.totalFrames + ' 帧'))
        if (project.hasAudio) chips.push(React.createElement('span', { key: 'audio', className: 'hvs-chip ok' }, '音效程序 ✓'))
      }

      const tabs = sceneList.map((item, index) => React.createElement('button', {
        key: item.id,
        type: 'button',
        className: 'hvs-tab' + (index === sceneIdx ? ' on' : ''),
        onClick: () => { setSceneIdx(index); setLocal(0) },
      }, item.name + ' · ' + fmtTime(item.duration)))

      const children = [
        React.createElement('div', { key: 'head', className: 'hvs-head' },
          React.createElement('span', { className: 'hvs-title' }, 'HTML / AVG 视频工作室'),
          ...chips,
        ),
        runtime.studioDir === null || runtime.studioDir === undefined ? null : React.createElement('div', { key: 'dir', className: 'hvs-mono' }, '引擎目录: ' + String(runtime.studioDir)),
        React.createElement('div', { key: 'tabs', className: 'hvs-tabs' }, ...tabs),
        React.createElement('div', { key: 'stage', className: 'hvs-stage' },
          React.createElement('iframe', {
            ref: iframeRef,
            title: 'scene preview',
            srcDoc: doc,
            onLoad: onIframeLoad,
            sandbox: 'allow-scripts allow-same-origin',
          }),
        ),
        React.createElement('div', { key: 'scrub', className: 'hvs-row' },
          React.createElement('button', { type: 'button', className: 'hvs-btn', onClick: () => setPlaying(!playing) }, playing ? '⏸ 暂停' : '▶ 播放'),
          React.createElement('input', {
            className: 'hvs-range', type: 'range', min: 0, max: duration, step: 0.01, value: local,
            onChange: (event) => { setPlaying(false); setLocal(Number(event.target.value)) },
          }),
          React.createElement('span', { className: 'hvs-mono' }, fmtTime(local) + ' / ' + fmtTime(duration)),
        ),
        React.createElement('div', { key: 'actions', className: 'hvs-row' },
          React.createElement('button', {
            type: 'button', className: 'hvs-btn primary', disabled: busy || runtime.running, onClick: startRender,
          }, runtime.running ? '渲染中…' : '渲染视频'),
          React.createElement('label', { className: 'hvs-note' }, '并行数'),
          React.createElement('input', {
            className: 'hvs-range', style: { flex: '0 0 90px', minWidth: '70px' }, type: 'number', min: 1, max: 4, value: workers,
            onChange: (event) => setWorkers(Number(event.target.value) || 0),
          }),
          React.createElement('button', { type: 'button', className: 'hvs-btn', onClick: exportFrame }, '导出当前帧'),
          React.createElement('button', { type: 'button', className: 'hvs-btn', onClick: openFolder }, '打开输出目录'),
        ),
      ]

      if (progress && progress.total) {
        children.push(React.createElement('div', { key: 'bar', className: 'hvs-row' },
          React.createElement('div', { className: 'hvs-bar', style: { flex: 1 } }, React.createElement('i', { style: { width: percent + '%' } })),
          React.createElement('span', { className: 'hvs-mono' },
            progress.written + '/' + progress.total + ' · ' + percent.toFixed(1) + '%' +
            (progress.fps ? ' · ' + progress.fps + 'f/s' : '') +
            (progress.etaMs ? ' · 剩余 ' + Math.ceil(progress.etaMs / 1000) + 's' : '')),
        ))
      }

      if (last) {
        children.push(React.createElement('div', { key: 'out', className: 'hvs-out' },
          React.createElement('span', { className: 'hvs-mono' }, last.out),
          React.createElement('span', { className: 'hvs-note' },
            fmtMB(last.sizeBytes) + ' · ' + last.frames + ' 帧 · ' + last.workers + ' 并行 · 渲染 ' + (last.renderMs / 1000).toFixed(1) + 's' +
            (last.audio ? ' · 音频 ' + last.audio.seconds + 's' : ' · 无音轨') +
            (last.warnings && last.warnings.length ? ' · 警告 ' + last.warnings.join(' | ') : '')),
        ))
      }

      if (frameNote) children.push(React.createElement('div', { key: 'frame', className: 'hvs-note' }, '已导出静帧: ' + frameNote))

      children.push(React.createElement('div', { key: 'media', className: 'hvs-media' },
        React.createElement('div', { className: 'hvs-row' },
          React.createElement('span', { className: 'hvs-note' }, '已有视频 / 图片：'),
          React.createElement('input', {
            className: 'hvs-input',
            placeholder: 'G:\\path\\to\\clip.mp4',
            value: mediaPath,
            onChange: (event) => setMediaPath(event.target.value),
          }),
        ),
        React.createElement('div', { className: 'hvs-row' },
          React.createElement('button', { type: 'button', className: 'hvs-btn', disabled: mediaBusy !== null, onClick: () => runMedia('probe') }, mediaBusy === 'probe' ? '探测中…' : '探测信息'),
          React.createElement('button', { type: 'button', className: 'hvs-btn', disabled: mediaBusy !== null, onClick: () => runMedia('analyze') }, mediaBusy === 'analyze' ? '分析中…' : '逐帧分析'),
          React.createElement('button', { type: 'button', className: 'hvs-btn', disabled: mediaBusy !== null, onClick: () => runMedia('sheet') }, mediaBusy === 'vision' ? '视觉点评中…' : '联系表 + 视觉点评'),
          React.createElement('span', { className: 'hvs-note' }, '叠加图片 / 抽帧也可以直接让我用工具做'),
        ),
        mediaReport === null ? null : React.createElement('div', { className: 'hvs-out' },
          React.createElement('span', { className: 'hvs-note' }, mediaReport.title),
          React.createElement('div', { className: 'hvs-pre' }, mediaReport.detail),
        ),
      ))

      const failure = error || runtime.error
      if (failure) children.push(React.createElement('div', { key: 'err', className: 'hvs-err' }, String(failure)))

      children.push(React.createElement('div', { key: 'note', className: 'hvs-note' },
        '预览在浏览器里实时 seek（场景可用 video 背景 + 图片叠加）；渲染与媒体处理交给无头 Chrome / ffmpeg 后台进程，界面不会卡。'))

      return React.createElement('div', { className: 'hvs' }, ...children)
    }

    slots.inject('tool.view.cordis', () => slots.register(
      { name: 'tool.view.cordis', key: 'self' },
      (props) => React.createElement(Studio, props),
    ))
  },
}
