/*!
 * html-video-studio audio kit
 * Injected into the render page as `window.__avgKit(ctx)`.
 * Everything here is deterministic: a seeded RNG keeps re-renders identical.
 */
window.__avgKit = function createAudioKit(ctx, info) {
  const sr = ctx.sampleRate
  const duration = (info && info.duration) || 0

  // ---------- deterministic RNG ----------
  let seed = ((info && info.seed) || 1337) >>> 0 || 1337
  const rng = () => {
    seed ^= seed << 13; seed >>>= 0
    seed ^= seed >> 17
    seed ^= seed << 5; seed >>>= 0
    return seed / 4294967296
  }
  const rand = (min, max) => (min === undefined ? rng() : min + rng() * (max - min))
  const pick = (list) => list[Math.floor(rng() * list.length) % list.length]

  // ---------- master chain ----------
  const master = ctx.createGain()
  master.gain.value = 1
  const limiter = ctx.createDynamicsCompressor()
  limiter.threshold.value = -3
  limiter.knee.value = 4
  limiter.ratio.value = 14
  limiter.attack.value = 0.002
  limiter.release.value = 0.18
  master.connect(limiter)
  limiter.connect(ctx.destination)

  // ---------- reverb bus ----------
  const reverbIn = ctx.createGain()
  reverbIn.gain.value = 1
  const reverb = ctx.createConvolver()
  reverb.buffer = makeImpulse(2.4, 2.5)
  const reverbOut = ctx.createGain()
  reverbOut.gain.value = 0.5
  reverbIn.connect(reverb)
  reverb.connect(reverbOut)
  reverbOut.connect(master)

  function makeImpulse(seconds, decay) {
    const len = Math.max(1, Math.floor(sr * seconds))
    const buffer = ctx.createBuffer(2, len, sr)
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch)
      for (let i = 0; i < len; i++) {
        const x = i / len
        data[i] = (rng() * 2 - 1) * Math.pow(1 - x, decay)
      }
    }
    return buffer
  }

  function makeNoiseBuffer(seconds) {
    const len = Math.max(1, Math.floor(sr * seconds))
    const buffer = ctx.createBuffer(1, len, sr)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < len; i++) data[i] = rng() * 2 - 1
    return buffer
  }

  const noiseCache = new Map()
  function noise(seconds) {
    const key = Math.round(seconds * 10) / 10
    if (!noiseCache.has(key)) noiseCache.set(key, makeNoiseBuffer(key))
    return noiseCache.get(key)
  }

  const clampTime = (t) => Math.max(0, Math.min(duration || Infinity, t))

  // ---------- plumbing ----------
  function connectOut(node, gain, pan) {
    const g = ctx.createGain()
    g.gain.value = gain === undefined ? 1 : gain
    node.connect(g)
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner()
      p.pan.value = Math.max(-1, Math.min(1, pan))
      g.connect(p)
      p.connect(master)
      return p
    }
    g.connect(master)
    return g
  }

  function send(node, wet) {
    const g = ctx.createGain()
    g.gain.value = wet === undefined ? 0.5 : wet
    node.connect(g)
    g.connect(reverbIn)
    return g
  }

  function adsr(param, start, dur, attack, release, peak) {
    const t0 = Math.max(0, start)
    const a = Math.max(0.0005, attack || 0.01)
    const r = Math.max(0.001, release || 0.08)
    const peakV = peak === undefined ? 1 : peak
    param.setValueAtTime(0.0001, t0)
    param.linearRampToValueAtTime(peakV, t0 + Math.min(a, Math.max(0.001, dur * 0.5)))
    const holdUntil = Math.max(t0 + a + 0.001, t0 + dur - r)
    param.setValueAtTime(peakV, holdUntil)
    param.exponentialRampToValueAtTime(0.0001, t0 + dur + r)
  }

  // ---------- instruments ----------
  function tone(opts) {
    const o = opts || {}
    const start = clampTime(o.start || 0)
    const dur = Math.max(0.01, o.dur === undefined ? 0.3 : o.dur)
    const gain = o.gain === undefined ? 0.25 : o.gain
    const osc = ctx.createOscillator()
    osc.type = o.type || 'sine'
    osc.frequency.setValueAtTime(Math.max(1, o.freq || 440), start)
    if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.to), start + dur)
    if (o.detune) osc.detune.value = o.detune
    const env = ctx.createGain()
    adsr(env.gain, start, dur, o.attack, o.release, gain)
    let tail = osc
    if (o.filter) {
      const f = ctx.createBiquadFilter()
      f.type = o.filter.type || 'lowpass'
      f.frequency.value = o.filter.freq || 1200
      f.Q.value = o.filter.q || 0.8
      osc.connect(f)
      tail = f
    }
    tail.connect(env)
    connectOut(env, 1, o.pan)
    if (o.wet) send(env, o.wet)
    osc.start(start)
    osc.stop(start + dur + 0.4)
    return osc
  }

  function noiseHit(opts) {
    const o = opts || {}
    const start = clampTime(o.start || 0)
    const dur = Math.max(0.01, o.dur === undefined ? 0.2 : o.dur)
    const src = ctx.createBufferSource()
    src.buffer = noise(Math.min(3, Math.max(0.2, dur + 0.1)))
    const f = ctx.createBiquadFilter()
    f.type = o.type || 'bandpass'
    f.frequency.setValueAtTime(o.freq || 1800, start)
    if (o.to) f.frequency.exponentialRampToValueAtTime(Math.max(40, o.to), start + dur)
    f.Q.value = o.q === undefined ? 0.9 : o.q
    const env = ctx.createGain()
    adsr(env.gain, start, dur, o.attack || 0.001, o.release || 0.12, o.gain === undefined ? 0.3 : o.gain)
    src.connect(f)
    f.connect(env)
    connectOut(env, 1, o.pan)
    if (o.wet) send(env, o.wet)
    src.start(start)
    src.stop(start + dur + 0.3)
    return src
  }

  function kick(opts) {
    const o = opts || {}
    const start = clampTime(o.start || 0)
    const gain = o.gain === undefined ? 0.7 : o.gain
    const osc = ctx.createOscillator()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(o.freq || 140, start)
    osc.frequency.exponentialRampToValueAtTime(o.to || 42, start + (o.dur || 0.22))
    const env = ctx.createGain()
    adsr(env.gain, start, o.dur || 0.22, 0.002, 0.05, gain)
    osc.connect(env)
    connectOut(env, 1, 0)
    osc.start(start)
    osc.stop(start + 0.6)
    return osc
  }

  function snare(opts) {
    const o = opts || {}
    noiseHit({ start: o.start, dur: o.dur || 0.16, type: 'highpass', freq: o.freq || 1500, gain: (o.gain === undefined ? 0.28 : o.gain) * 0.9, q: 0.5 })
    tone({ freq: 190, start: o.start, dur: 0.08, type: 'triangle', gain: (o.gain === undefined ? 0.28 : o.gain) * 0.5, attack: 0.001, release: 0.03 })
  }

  function hat(opts) {
    const o = opts || {}
    noiseHit({ start: o.start, dur: o.dur || 0.05, type: 'highpass', freq: o.freq || 6500, gain: o.gain === undefined ? 0.12 : o.gain, q: 1.2 })
  }

  function bell(opts) {
    const o = opts || {}
    const start = clampTime(o.start || 0)
    const freq = o.freq || 880
    const dur = o.dur === undefined ? 1.2 : o.dur
    const gain = o.gain === undefined ? 0.22 : o.gain
    const carrier = ctx.createOscillator()
    carrier.type = 'sine'
    carrier.frequency.value = freq
    const mod = ctx.createOscillator()
    mod.type = 'sine'
    mod.frequency.value = freq * (o.ratio || 2.01)
    const modGain = ctx.createGain()
    modGain.gain.setValueAtTime(freq * (o.index === undefined ? 1.4 : o.index), start)
    modGain.gain.exponentialRampToValueAtTime(1, start + dur)
    mod.connect(modGain)
    modGain.connect(carrier.frequency)
    const env = ctx.createGain()
    env.gain.setValueAtTime(0.0001, start)
    env.gain.exponentialRampToValueAtTime(gain, start + 0.006)
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur)
    carrier.connect(env)
    connectOut(env, 1, o.pan)
    send(env, o.wet === undefined ? 0.45 : o.wet)
    carrier.start(start); carrier.stop(start + dur + 0.2)
    mod.start(start); mod.stop(start + dur + 0.2)
    return carrier
  }

  function chime(opts) {
    const o = opts || {}
    const notes = o.notes || [523.25, 659.25, 783.99, 1046.5]
    const step = o.step === undefined ? 0.09 : o.step
    const start = o.start || 0
    notes.forEach((freq, i) => {
      bell({ freq, start: start + i * step, dur: o.dur === undefined ? 1.1 : o.dur, gain: (o.gain === undefined ? 0.2 : o.gain) / (1 + i * 0.25), pan: (i - notes.length / 2) * 0.12, wet: o.wet })
    })
  }

  function pad(opts) {
    const o = opts || {}
    const start = clampTime(o.start || 0)
    const dur = o.dur === undefined ? 3 : o.dur
    const chord = o.chord || [220, 277.18, 329.63]
    const gain = o.gain === undefined ? 0.12 : o.gain
    chord.forEach((freq, i) => {
      const osc = ctx.createOscillator()
      osc.type = o.type || 'sawtooth'
      osc.frequency.value = freq
      osc.detune.value = (i - chord.length / 2) * 6
      const f = ctx.createBiquadFilter()
      f.type = 'lowpass'
      f.frequency.setValueAtTime(o.cutoff || 900, start)
      f.frequency.linearRampToValueAtTime((o.cutoff || 900) * (o.open === undefined ? 1.6 : o.open), start + dur * 0.8)
      f.Q.value = 0.7
      const env = ctx.createGain()
      env.gain.setValueAtTime(0.0001, start)
      env.gain.linearRampToValueAtTime(gain, start + Math.min(1.2, dur * 0.4))
      env.gain.linearRampToValueAtTime(0.0001, start + dur)
      osc.connect(f)
      f.connect(env)
      connectOut(env, 1, o.pan === undefined ? (i - chord.length / 2) * 0.35 : o.pan)
      send(env, o.wet === undefined ? 0.35 : o.wet)
      osc.start(start)
      osc.stop(start + dur + 0.1)
    })
  }

  function whoosh(opts) {
    const o = opts || {}
    const start = clampTime(o.start || 0)
    const dur = o.dur === undefined ? 0.9 : o.dur
    const src = ctx.createBufferSource()
    src.buffer = noise(Math.min(3, dur + 0.2))
    const f = ctx.createBiquadFilter()
    f.type = 'bandpass'
    f.Q.value = o.q === undefined ? 1.1 : o.q
    f.frequency.setValueAtTime(o.from || 400, start)
    f.frequency.exponentialRampToValueAtTime(o.to || 3200, start + dur)
    const env = ctx.createGain()
    env.gain.setValueAtTime(0.0001, start)
    env.gain.linearRampToValueAtTime(o.gain === undefined ? 0.3 : o.gain, start + dur * 0.55)
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur)
    src.connect(f)
    f.connect(env)
    connectOut(env, 1, o.pan || 0)
    send(env, o.wet === undefined ? 0.3 : o.wet)
    src.start(start)
    src.stop(start + dur + 0.1)
    return src
  }

  function impact(opts) {
    const o = opts || {}
    const start = clampTime(o.start || 0)
    const gain = o.gain === undefined ? 0.55 : o.gain
    kick({ start, gain: gain * 0.9, freq: o.low || 110, to: 32, dur: 0.45 })
    noiseHit({ start, dur: 0.35, type: 'lowpass', freq: 900, q: 0.6, gain: gain * 0.5 })
    send(noiseHit({ start: start + 0.01, dur: 0.5, type: 'highpass', freq: 2400, q: 0.4, gain: gain * 0.18 }), 0.6)
  }

  function blip(opts) {
    const o = opts || {}
    tone({ freq: o.freq || 1200, start: o.start || 0, dur: o.dur || 0.05, type: 'square', gain: o.gain === undefined ? 0.08 : o.gain, attack: 0.001, release: 0.02, pan: o.pan })
  }

  function typing(opts) {
    const o = opts || {}
    const start = o.start || 0
    const count = o.count || 12
    const step = o.step || 0.07
    for (let i = 0; i < count; i++) {
      noiseHit({ start: start + i * step + rand(-0.01, 0.01), dur: 0.03, type: 'bandpass', freq: rand(1600, 4200), q: 2.5, gain: (o.gain === undefined ? 0.12 : o.gain) * rand(0.6, 1) })
    }
  }

  function seq(opts) {
    const o = opts || {}
    const notes = o.notes || []
    const step = o.step === undefined ? 0.25 : o.step
    notes.forEach((note, i) => {
      if (note === 0 || note === null) return
      const freq = typeof note === 'number' ? note : note && note.freq
      const start = (o.start || 0) + i * step
      const dur = (note && note.dur) || o.dur || Math.min(step * 1.8, 0.9)
      if (!freq) return
      tone({ freq, start, dur, type: o.type || 'triangle', gain: o.gain === undefined ? 0.16 : o.gain, attack: o.attack || 0.005, release: o.release || 0.08, pan: o.pan })
    })
  }

  function lfo(opts) {
    const o = opts || {}
    const osc = ctx.createOscillator()
    osc.type = o.type || 'sine'
    osc.frequency.value = o.rate || 5
    const g = ctx.createGain()
    g.gain.value = o.depth === undefined ? 100 : o.depth
    osc.connect(g)
    if (o.target) g.connect(o.target)
    osc.start(o.start || 0)
    osc.stop(o.start === undefined ? (duration || 30) : o.start + (o.dur || duration || 30))
    return g
  }

  function fadeMaster(opts) {
    const o = opts || {}
    const total = duration || 0
    const inSec = o.in === undefined ? 0 : o.in
    const outSec = o.out === undefined ? 0.5 : o.out
    master.gain.setValueAtTime(0.0001, 0)
    if (inSec > 0) master.gain.linearRampToValueAtTime(1, inSec)
    else master.gain.setValueAtTime(1, 0)
    if (outSec > 0 && total > outSec) master.gain.setValueAtTime(1, Math.max(inSec, total - outSec))
    if (outSec > 0) master.gain.linearRampToValueAtTime(0.0001, total)
  }

  const noteTable = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 }
  function hz(note) {
    if (typeof note === 'number') return note
    const m = /^([A-G][#b]?)(-?\d)$/.exec(String(note).trim())
    if (!m) return 440
    const semis = noteTable[m[1]]
    const octave = Number(m[2])
    return 440 * Math.pow(2, (semis + (octave - 4) * 12 - 9) / 12)
  }

  return {
    ctx, sr, duration, master, limiter, reverbIn,
    rng, rand, pick,
    connectOut, send, adsr,
    tone, noise: noiseHit, kick, snare, hat, bell, chime, pad, whoosh, impact, blip, typing, seq, lfo, fadeMaster, hz,
  }
}
