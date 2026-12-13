/*!
 * html-video-studio scene harness
 * Injected before any scene script. Gives the renderer deterministic control:
 *   window.__avgSeek(ms, seconds)  -> pause all CSS/WAAPI animations at a time
 *   window.__avgReady()            -> boolean
 *   window.__avgError              -> last error thrown by the scene hook
 */
;(() => {
  const state = { t: 0, seeks: 0, error: null }
  window.__avgState = state

  function pauseAnimations(ms) {
    if (typeof document.getAnimations !== 'function') return 0
    let count = 0
    let anims
    try {
      anims = document.getAnimations()
    } catch (error) {
      state.error = String((error && error.message) || error)
      return 0
    }
    for (const anim of anims) {
      try {
        const target = anim.effect && anim.effect.target
        if (target && target.id === '__avg_pump') continue
        if (typeof anim.cancel === 'function' && anim.playState === 'idle') {
          // idle animations cannot be sampled; start them so currentTime is meaningful
          anim.play()
        }
        anim.pause()
        anim.currentTime = ms
        count++
      } catch {
        /* ignore unsupported animations */
      }
    }
    return count
  }

  window.__avgSeek = function seek(ms, seconds) {
    const timeMs = Number(ms) || 0
    state.t = timeMs
    state.seeks++
    if (typeof window.__seek === 'function') {
      try {
        window.__seek(seconds === undefined ? timeMs / 1000 : seconds, timeMs)
      } catch (error) {
        state.error = String((error && error.message) || error)
      }
    }
    const animated = pauseAnimations(timeMs)
    return animated
  }

  window.__avgReady = function ready() {
    return document.readyState === 'complete'
  }

  /**
   * Seek a <video> element used as a scene background and register the decode
   * wait as pending work. Call it from your `window.__seek(seconds)` hook:
   *
   *   window.__seek = (seconds) => { window.__avgSeekVideo('video#bg', seconds, { offset: 0 }) }
   *
   * The renderer awaits window.__avgFlush() before capturing, so the frame is
   * decoded rather than the previous one.
   */
  window.__avgAsync = null
  window.__avgSeekVideo = function seekVideo(target, seconds, options) {
    const video = typeof target === 'string' ? document.querySelector(target) : target
    if (!video) return false
    const opts = options || {}
    const offset = Number(opts.offset) || 0
    const duration = Number(video.duration)
    if (!Number.isFinite(duration) || duration <= 0) return false
    let wanted = Number(seconds) + offset
    if (opts.loop !== false && Number(opts.timeline) > 0) wanted = wanted % Number(opts.timeline)
    else wanted = Math.min(duration - 0.001, Math.max(0, wanted))
    try {
      video.pause()
    } catch {
      /* ignore */
    }
    if (Math.abs(video.currentTime - wanted) < 0.0005 && video.readyState >= 2) return true
    try {
      video.currentTime = wanted
    } catch {
      return false
    }
    window.__avgAsync = new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        video.removeEventListener('seeked', finish)
        resolve(true)
      }
      video.addEventListener('seeked', finish, { once: true })
      if (typeof video.requestVideoFrameCallback === 'function') video.requestVideoFrameCallback(finish)
      setTimeout(finish, opts.timeoutMs || 600)
    })
    return true
  }

  /** Await pending media decode work registered during the last seek. */
  window.__avgFlush = async function flush() {
    const pending = window.__avgAsync
    window.__avgAsync = null
    if (pending) {
      try {
        await pending
      } catch {
        /* ignore decode failure; the frame is still captured */
      }
    }
    return true
  }

  // A never-paused, visually inert element keeps the compositor producing
  // frames. Without it, a fully paused page can make Page.captureScreenshot
  // wait forever for a compositor frame that never arrives.
  function installFramePump() {
    if (document.getElementById('__avg_pump')) return
    const pump = document.createElement('div')
    pump.id = '__avg_pump'
    pump.setAttribute('aria-hidden', 'true')
    pump.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;pointer-events:none;z-index:2147483647;' +
      'animation:__avgPumpKeyframes 1s linear infinite;background:transparent'
    const style = document.createElement('style')
    style.textContent = '@keyframes __avgPumpKeyframes{0%{opacity:1}50%{opacity:0.999}100%{opacity:1}}'
    document.head.appendChild(style)
    document.body.appendChild(pump)
  }

  // Scenes should not scroll or select; keep pixel output stable.
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style')
    style.textContent = 'html,body{margin:0;padding:0;overflow:hidden;background:#000}*{-webkit-user-select:none;user-select:none}'
    document.head.appendChild(style)
    installFramePump()
  }, { once: true })
})()
