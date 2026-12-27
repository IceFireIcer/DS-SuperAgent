// 48 kHz stereo Foley. Run with Node and FFmpeg before encoding the previews.
import { mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const runtime = join(import.meta.dirname, '..', 'assets', 'startup')
const work = join(import.meta.dirname, 'render', 'film')
const rate = 48_000
const frames = rate * 6
const mix = new Float32Array(2 * frames)
const catchUp = (105 - 1) * rate / 30

let seed = 0x671e2a31
function noise() {
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  return (seed >>> 0) / 0x80000000 - 1
}

// Turbulence through two soft band limits, shared between ears with
// independent near-field ripples. The current follows the turn to the right.
const slow = [0, 0]
const fast = [0, 0]
for (let i = catchUp; i < frames; i++) {
  const time = (i - catchUp) / rate
  const turn = Math.sin(3.4 * time - .9)
  const wave = (1 - Math.exp(-time * 17)) * Math.exp(-time * 2.3)
  const eddy = Math.exp(-(((time - .56) / .25) ** 2))
  const flow = noise()
  for (const channel of [0, 1]) {
    const sample = .64 * flow + .36 * noise()
    slow[channel] += (sample - slow[channel]) * .034
    fast[channel] += (sample - fast[channel]) * (.123 + turn * .02)
    const pan = 1 + (channel ? .14 : -.14) * turn
    mix[i * 2 + channel] = (fast[channel] - slow[channel]) * pan * wave * (1 + .6 * eddy)
  }
}

// Small air pockets break at different depths. Short, rising resonances
// merge into the wash, including at the attack of the first bubble.
for (let bubble = 0; bubble < 71; bubble++) {
  const delay = 1.32 * (.5 + noise() / 2) ** 1.9
  const first = catchUp + Math.round(delay * rate)
  const frequency = 810 + noise() * 370
  const amplitude = (.054 + noise() * .024) * Math.exp(-delay * 2.4)
  const pan = .45 * noise()
  const decay = 40 + noise() * 12
  for (let i = first; i < first + rate * .2; i++) {
    const t = (i - first) / rate
    const envelope = (1 - Math.exp(-t * 190)) * Math.exp(-t * decay)
    const ripple = amplitude * envelope * Math.sin(2 * Math.PI * frequency * t * (1 + .97 * t))
    mix[i * 2] += ripple * (1 - pan)
    mix[i * 2 + 1] += ripple * (1 + pan)
  }
}

mkdirSync(runtime, { recursive: true })
mkdirSync(work, { recursive: true })
const master = join(work, 'wait-for-me.wav')
const output = join(runtime, 'wait-for-me.ogg')
function ffmpeg(args, input) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-y', ...args], { input, encoding: 'utf8' })
  if (result.status !== 0) throw result.error ?? new Error(result.stderr)
  return result.stderr
}
function levels(file) {
  const report = ffmpeg(['-i', file, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'])
  return JSON.parse(report.slice(report.lastIndexOf('{'), report.lastIndexOf('}') + 1))
}
const source = join(work, 'current.wav')
ffmpeg(['-f', 'f32le', '-ar', String(rate), '-ac', '2', '-i', 'pipe:0', '-af',
  'highpass=f=220,lowpass=f=2200,lowpass=f=3100,afade=t=out:st=5.2:d=0.7', '-c:a', 'pcm_s24le', source], mix)
const gain = -30 - Number(levels(source).input_i)
ffmpeg(['-i', source, '-af', 'volume=' + gain + 'dB', '-c:a', 'pcm_s24le', master])
ffmpeg(['-i', master, '-c:a', 'libopus', '-b:a', '56k', '-compression_level', '10', output])
const { input_i, input_tp } = levels(output)
console.log(input_i, 'LUFS,', input_tp, 'dBTP')
if (!(Math.abs(Number(input_i) + 30) <= 1 && Number(input_tp) <= -12)) throw new Error('Check the Opus mix')
