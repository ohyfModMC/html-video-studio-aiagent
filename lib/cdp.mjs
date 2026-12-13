// Zero-dependency Chromium control over the DevTools Protocol.
// Verified against Chrome 151 / Edge 157 headless=new on Windows.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CHROME_CANDIDATES = [
  process.env.DSH_CHROME_PATH,
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]

/** Find a usable Chromium-family executable. */
export function findChrome(explicit) {
  return [explicit, ...CHROME_CANDIDATES].filter(Boolean).find((p) => existsSync(p)) ?? null
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Minimal CDP client: one socket, flattened sessions. */
class Connection {
  constructor(url, label) {
    this.label = label
    this.seq = 0
    this.pending = new Map()
    this.listeners = new Set()
    this.sockets = []
    this.url = url
  }

  async open() {
    const ws = new WebSocket(this.url)
    this.ws = ws
    await new Promise((resolve, reject) => {
      ws.onopen = () => resolve()
      ws.onerror = (event) => reject(new Error(`CDP websocket failed: ${event?.message ?? 'error'}`))
    })
    ws.onmessage = (event) => this.#onMessage(event.data)
    ws.onclose = () => {
      for (const { reject } of this.pending.values()) reject(new Error('CDP connection closed'))
      this.pending.clear()
    }
    return this
  }

  #onMessage(raw) {
    let msg
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'))
    } catch {
      return
    }
    if (msg.id !== undefined) {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      if (msg.error) entry.reject(Object.assign(new Error(msg.error.message ?? 'CDP error'), { cdp: msg.error }))
      else entry.resolve(msg.result)
      return
    }
    for (const fn of this.listeners) {
      try {
        fn(msg)
      } catch {
        /* listener errors stay local */
      }
    }
  }

  send(method, params = {}, sessionId) {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      const payload = { id, method, params }
      if (sessionId) payload.sessionId = sessionId
      this.ws.send(JSON.stringify(payload))
    })
  }

  on(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  close() {
    try {
      this.ws?.close()
    } catch {
      /* already gone */
    }
  }
}

/** One page target with a session-scoped send(). */
export class Page {
  constructor(conn, sessionId, targetId, size) {
    this.conn = conn
    this.sessionId = sessionId
    this.targetId = targetId
    this.width = size.width
    this.height = size.height
    this.url = null
    this.#attachEvents()
  }

  #attachEvents() {
    this.unhook = this.conn.on((msg) => {
      if (msg.sessionId !== this.sessionId) return
      if (msg.method === 'Inspector.targetCrashed') this.crashed = true
      for (const fn of this.pageListeners ?? []) fn(msg)
    })
  }

  onMessage(fn) {
    this.pageListeners ??= new Set()
    this.pageListeners.add(fn)
    return () => this.pageListeners.delete(fn)
  }

  send(method, params = {}) {
    return this.conn.send(method, params, this.sessionId)
  }

  get crashed() {
    return this._crashed === true
  }

  set crashed(value) {
    this._crashed = value
  }

  async init({ timeout = 15000 } = {}) {
    await this.send('Page.enable')
    await this.send('Runtime.enable')
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: this.width,
      height: this.height,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: this.width,
      screenHeight: this.height,
    })
    await this.send('Emulation.setVisibleSize', { width: this.width, height: this.height }).catch(() => {})
    await this.send('Page.setLifecycleEventsEnabled', { enabled: true }).catch(() => {})
    this.lifecycle = { loaded: false }
    this.onMessage((msg) => {
      if (msg.method === 'Page.loadEventFired') this.lifecycle.loaded = true
    })
    return this
  }

  /** Evaluate an expression in the page; resolves to the JSON value. */
  async evaluate(expression, { awaitPromise = false, returnByValue = true, timeout = 120000 } = {}) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue,
      timeout,
      userGesture: true,
    })
    if (result.exceptionDetails) {
      const text = result.exceptionDetails.exception?.description
        ?? result.exceptionDetails.text
        ?? 'page exception'
      throw new Error(text)
    }
    return returnByValue ? result.result.value : result.result
  }

  async navigate(url) {
    this.lifecycle.loaded = false
    await this.send('Page.navigate', { url })
    this.url = url
  }

  async waitForLoad({ timeout = 20000 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (this.lifecycle?.loaded) return true
      await sleep(20)
    }
    throw new Error('page load timeout')
  }

  /** Add a script that runs before any page script on every navigation. */
  async addInitScript(source) {
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source })
  }

  async screenshot({ format = 'png', quality, fromSurface = true } = {}) {
    const params = { format, fromSurface, captureBeyondViewport: false, optimizeForSpeed: format === 'png' }
    if (format === 'jpeg') params.quality = quality ?? 92
    const shot = await this.send('Page.captureScreenshot', params)
    return Buffer.from(shot.data, 'base64')
  }

  async close() {
    this.unhook?.()
    await this.conn.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {})
  }
}

/** A launched browser instance owning one CDP connection and a temp profile. */
export class Browser {
  constructor(proc, conn, profileDir, exe) {
    this.proc = proc
    this.conn = conn
    this.profileDir = profileDir
    this.exe = exe
    this.pages = new Set()
  }

  static async launch({ exe, headless = true, width = 1280, height = 720, extraArgs = [], profilePrefix = 'html-video-studio-' } = {}) {
    const chrome = findChrome(exe)
    if (!chrome) throw new Error('No Chromium browser found (set DSH_CHROME_PATH)')
    const profileDir = await mkdtemp(join(tmpdir(), profilePrefix))
    const args = [
      headless ? '--headless=new' : '--headless=old',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-sync',
      '--disable-extensions',
      '--disable-component-update',
      '--disable-default-apps',
      '--disable-client-side-phishing-detection',
      '--disable-hang-monitor',
      '--disable-ipc-flooding-protection',
      '--disable-popup-blocking',
      '--disable-prompt-on-repost',
      '--metrics-recording-only',
      '--mute-audio',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--force-color-profile=srgb',
      '--allow-file-access-from-files',
      '--autoplay-policy=no-user-gesture-required',
      '--run-all-compositor-stages-before-draw',
      '--deterministic-mode',
      `--window-size=${width},${height}`,
      ...extraArgs,
      'about:blank',
    ]
    const proc = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stderr = ''
    let endpoint = null
    const onData = (chunk) => {
      stderr += chunk.toString('utf8')
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr)
      if (match && !endpoint) endpoint = match[1]
    }
    proc.stdout?.on('data', onData)
    proc.stderr?.on('data', onData)
    const deadline = Date.now() + 25000
    let exited = false
    proc.once('exit', () => { exited = true })
    while (!endpoint && Date.now() < deadline) {
      if (exited) throw new Error(`browser exited before DevTools endpoint was ready:\n${stderr.slice(-2000)}`)
      await sleep(50)
    }
    if (!endpoint) {
      proc.kill()
      throw new Error(`browser DevTools endpoint timeout:\n${stderr.slice(-2000)}`)
    }
    const conn = await new Connection(endpoint, 'browser').open()
    const browser = new Browser(proc, conn, profileDir, chrome)
    browser.bootstrap = stderr
    return browser
  }

  async newPage({ width, height } = {}) {
    const w = width ?? 1280
    const h = height ?? 720
    const { targetId } = await this.conn.send('Target.createTarget', {
      url: 'about:blank',
      newWindow: false,
      background: false,
    })
    const { sessionId } = await this.conn.send('Target.attachToTarget', { targetId, flatten: true })
    const page = new Page(this.conn, sessionId, targetId, { width: w, height: h })
    await page.init()
    this.pages.add(page)
    return page
  }

  async close() {
    for (const page of this.pages) {
      try {
        page.unhook?.()
      } catch {
        /* ignore */
      }
    }
    this.pages.clear()
    this.conn.close()
    const exited = new Promise((resolveExit) => {
      if (this.proc.exitCode !== null || this.proc.signalCode !== null) resolveExit()
      else this.proc.once('exit', () => resolveExit())
    })
    try {
      this.proc.kill()
    } catch {
      /* ignore */
    }
    // Wait for the tree to actually release the CPU before the next browser boots.
    await Promise.race([exited, sleep(4000)])
    await rm(this.profileDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}
