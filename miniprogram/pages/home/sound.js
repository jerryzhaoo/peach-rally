export const defaultSound = { enabled: true, volume: 70, vibration: true }

/** @param {unknown} value */
export function readSound(value) {
  const saved = value && typeof value === 'object' ? /** @type {Partial<typeof defaultSound>} */ (value) : {}
  const volume = typeof saved.volume === 'number' && Number.isFinite(saved.volume)
    ? Math.round(Math.max(0, Math.min(100, saved.volume))) : defaultSound.volume
  return {
    enabled: typeof saved.enabled === 'boolean' ? saved.enabled : defaultSound.enabled,
    volume,
    vibration: typeof saved.vibration === 'boolean' ? saved.vibration : defaultSound.vibration,
  }
}

/** @param {AudioContext} context */
export function createCueSound(context) {
  const tones = [740, 494].map((frequency, lane) => {
    const rate = context.sampleRate || 44100
    const buffer = context.createBuffer(1, Math.round(rate * (lane === 1 ? .22 : .13)), rate)
    const channel = buffer.getChannelData(0)
    for (let i = 0; i < channel.length; i++) {
      const t = i / rate
      const release = Math.min(1, (channel.length - i) / (rate * .015))
      const envelope = Math.min(1, t / .004) * Math.exp(-t / (lane === 1 ? .074 : .035)) * release
      const phase = 2 * Math.PI * frequency * t
      channel[i] = .38 * envelope * (.69 * Math.sin(phase) + .23 * Math.sin(phase * 2.01) + .08 * Math.sin(phase * 3))
    }
    return buffer
  })
  /** @type {AudioBufferSourceNode | null} */
  let active = null
  const gain = context.createGain()
  gain.connect(context.destination)
  const stop = () => {
    try { active?.stop() } catch {}
    active = null
  }
  return {
    wake() { if (context.state === 'suspended') return context.resume() },
    /** @param {number} lane @param {number} volume */
    play(lane, volume) {
      stop()
      if (volume <= 0) return
      const source = context.createBufferSource()
      source.buffer = tones[lane] || tones[0]
      gain.gain.value = volume / 100
      source.connect(gain)
      source.onended = () => { source.disconnect(); if (active === source) active = null }
      active = source
      source.start(0)
    },
    stop,
    close() { stop(); gain.disconnect(); return context.close() },
  }
}
