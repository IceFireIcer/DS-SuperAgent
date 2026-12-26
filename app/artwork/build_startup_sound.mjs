// Run with Node and FFmpeg. All layers are synthesized here at 48 kHz.
import { mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const runtime = join(import.meta.dirname, '..', 'assets', 'startup')
const sampleRate = 48_000
const frames = 6 * sampleRate
const mix = new Float32Array(frames * 2)
const tau = 2 * Math.PI

function resonance(start, frequency, level, pan, decay, bend = 0, travel = 0) {
  const first = Math.round(start * sampleRate)
  for (let i = first; i < frames; i++) {
    const t = (i - first) / sampleRate
    const envelope = (1 - Math.exp(-t * 140)) * Math.exp(-t * decay)
    const phase = frequency * t + bend * (t + Math.expm1(-36 * t) / 36)
    const amplitude = Math.sin(tau * phase) * level * envelope
    const direction = (1 + pan + travel * (1 - Math.exp(-t * 4))) * Math.PI / 4
    mix[2 * i] += amplitude * Math.cos(direction)
    mix[2 * i + 1] += amplitude * Math.sin(direction)
  }
}

// First Drop and Signature. The same rising bubble, closer the second time.
for (const [start, clarity] of [[.4, .45], [5.52, 1]]) {
  resonance(start, 347, .08, 0, 21, 541)
  resonance(start + .017, 724, .08 * clarity, 0, 5.7)
  resonance(start + .023, 1081, .06 * clarity, .1, 6.3)
  resonance(start + .04, 1638, .03 * clarity, -.2, 7.4)
}

// Glass Resonance and Three Currents. Alternating, inharmonic moving reflections.
resonance(.86, 894, .055, 0, 6)
for (const [start, frequency, travel] of [[.9, 294, -.78], [1.13, 387, .12], [1.42, 521, .8]]) {
  resonance(start, frequency, .038, 0, 2.9, 12, travel)
  resonance(start + .015, frequency * 2.41, .013, 0, 4, 0, -travel)
}

// Pressure and Breach. A short sub-bass bloom underneath the water release.
resonance(2.16, 58, .055, -.2, 3, 18)
resonance(2.71, 112, .104, 0, 3, -54)
resonance(2.86, 133, .054, 0, 2.7, -22)
resonance(2.96, 827, .035, 0, 4, -13, .56)

// Weightless. Air bubbles spiral from the near left to the far right.
for (let i = 0; i < 19; i++) {
  const pan = Math.sin(i * .46 - 1)
  resonance(3.34 + i * .111, 440 + 240 * Math.sin(i * 3.8), .017, pan, 17, 310)
}
resonance(3.56, 436, .022, .2, 1.9, -6, -.54)
resonance(4.71, 651, .019, -.42, 2.4, 4, .66)

let seed = 0x671e2a31
function noise() {
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  return (seed >>> 0) / 0x80000000 - 1
}

// Deep Ocean. Filter fresh noise at two time scales for each ear.
const low = [0, 0]
const mid = [0, 0]
for (let i = 0; i < frames; i++) {
  const time = i / sampleRate
  const pressure = .018 * Math.sin(tau * 48 * time + Math.sin(2 * time))
    + .008 * Math.sin(tau * 87 * time)
  const breach = Math.max(0, time - 2.7)
  const wave = (1 - Math.exp(-breach * 9)) * Math.exp(-breach * 2.95)
  const spray = Math.exp(-(((time - 2.965) / .16) ** 2)) * .012
  // Duck the environment for the four frames just before F082.
  const hold = Math.min(1, Math.max(.05, (Math.abs(time - 2.63) - .04) / .055))
  const envelope = hold * Math.min(1, time * 9, (6 - time) * 4.5)
  for (const channel of [0, 1]) {
    const sample = noise()
    low[channel] += (sample - low[channel]) * .005
    mid[channel] += (sample - mid[channel]) * .057
    const index = 2 * i + channel
    const tap = i - (channel ? 3671 : 2513)
    if (tap >= 0) mix[index] += .19 * mix[2 * tap + 1 - channel]
    mix[index] += pressure + .16 * low[channel] + sample * spray
      + wave * (low[channel] * .6 + mid[channel] * .36)
    mix[index] *= envelope
  }
}

mkdirSync(runtime, { recursive: true })
const master = join(import.meta.dirname, 'glass-sea-gate.wav')
function ffmpeg(args, input) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args],
    { input, stdio: ['pipe', 'inherit', 'inherit'] })
  if (result.status !== 0) throw result.error ?? new Error('FFmpeg exited with code ' + result.status)
}
ffmpeg(['-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', 'pipe:0',
  '-af', 'loudnorm=I=-23:TP=-6.5:LRA=10', '-ar', '48000', '-c:a', 'pcm_s24le', master], mix)
ffmpeg(['-i', master, '-c:a', 'libopus', '-b:a', '64k', '-compression_level', '10',
  join(runtime, 'glass-sea-gate.ogg')])
