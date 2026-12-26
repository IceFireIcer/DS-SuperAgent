// From app/artwork, after the Blender master pass and build_startup_sound.mjs:
// node encode_startup_webp.mjs [--previews]
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'

const art = import.meta.dirname
const runtime = join(art, '..', 'assets', 'startup')
const width = 1280
const height = 720
const frames = 180
const lockup = 170
const clock = index => Math.round(index * 1000 / 30)
const duration = index => clock(index + 1) - clock(index)
const framePath = (folder, frame) => join(folder, 'frame_' + String(frame).padStart(4, '0') + '.png')

function ease(value) {
  const t = Math.min(1, Math.max(0, value))
  return t * t * (3 - 2 * t)
}

// Widen the desktop composition to leave room for live status text. Open
// the aperture fully for the close pass, then match the original SVG at rest.
async function compose(folder, frame, ocean) {
  const zoom = ease((frame - 75) / 12) - ease((frame - 109) / 13) + ease((frame - 141) / 23)
  const extent = 2 * Math.round(512 + 128 * zoom)
  const shot = sharp(framePath(folder, frame)).resize(extent)
  const focus = ease((frame - 84) / 10) - ease((frame - 101) / 10)
  if (frame < 159) shot.blur(.9 * (1 + .8 * focus))
  const { data, info } = await shot.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const left = (width - extent) / 2
  const top = Math.floor((height - info.height) / 2)
  const rgba = Buffer.from(ocean)
  for (let y = 0; y < info.height; y++) {
    let dst = 4 * ((y + top) * width + left)
    for (let src = 4 * y * extent; src < 4 * (y + 1) * extent; src += 4, dst += 4) {
      if (data[src + 3] < 14) continue
      const alpha = data[src + 3] / 255
      for (let c = 0; c < 3; c++) {
        rgba[dst + c] = Math.round(ocean[dst + c] + alpha * (data[src + c] - ocean[dst + c]))
      }
    }
  }
  // A feathered overlap keeps low-bitrate glass edges from forming a box on
  // the static water plate. During the breach the whale fills the entire lens.
  if (frame < 82 || frame >= 146) {
    const margin = frame < 82 ? 80 : 112
    const bottom = frame < 82 ? 704 : 688
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const edge = Math.min(x - margin, width - margin - x, y - 32, bottom - y)
        rgba[(y * width + x) * 4 + 3] = Math.min(255, Math.max(0, edge * 4))
      }
    }
  }
  return rgba
}

async function encode(folder, ocean, quality) {
  const ffmpeg = spawn('ffmpeg', ['-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba',
    '-s', '1280x720', '-framerate', '30', '-i', 'pipe:0', '-pix_fmt', 'bgra', '-c:v', 'libwebp_anim',
    '-compression_level', '6', '-quality', String(quality), '-loop', '1', '-f', 'webp', 'pipe:1'],
  { stdio: ['pipe', 'pipe', 'inherit'] })
  const chunks = []
  ffmpeg.stdout.on('data', chunk => chunks.push(chunk))
  const done = once(ffmpeg, 'close')
  try {
    for (let frame = 1; frame < lockup; frame++) {
      const pixels = await compose(folder, frame, ocean)
      if (!ffmpeg.stdin.write(pixels)) await once(ffmpeg.stdin, 'drain')
    }
  } finally {
    ffmpeg.stdin.end()
  }
  assert.equal((await done)[0], 0, 'WebP encoding failed')
  return Buffer.concat(chunks)
}

// An ANMF contains a 16-byte frame header followed by the image subchunks.
// One lossless replacement clears the entire canvas. Each subsequent tick
// composites a transparent pixel so that identical frames stay identical.
function stillFrame(webp, w, h, index) {
  assert.equal(webp.toString('ascii', 12, 16), 'VP8L')
  const header = Buffer.alloc(24)
  header.write('ANMF')
  header.writeUInt32LE(16 + webp.length - 12, 4)
  header.writeUIntLE(w - 1, 14, 3)
  header.writeUIntLE(h - 1, 17, 3)
  header.writeUIntLE(duration(index), 20, 3)
  header[23] = w === width ? 2 : 0
  return Buffer.concat([header, webp.subarray(12)])
}

async function finish(movie, mark) {
  let index = 0
  for (let offset = 12; offset < movie.length;) {
    const size = movie.readUInt32LE(offset + 4)
    const type = movie.toString('ascii', offset, offset + 4)
    if (type === 'ANIM') movie.writeUInt16LE(1, offset + 12)
    if (type === 'ANMF') {
      movie.writeUIntLE(duration(index++), offset + 20, 3)
    }
    offset += 8 + size + (size & 1)
  }
  assert.equal(index, lockup - 1, 'Unexpected merged frame before the hold')
  const clear = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#0000' } })
    .webp({ lossless: true }).toBuffer()
  const parts = [movie, stillFrame(mark, width, height, index)]
  for (let tick = lockup; tick < frames; tick++) parts.push(stillFrame(clear, 1, 1, tick))
  const film = Buffer.concat(parts)
  film.writeUInt32LE(film.length - 8, 4)
  return film
}

async function verify(film, mark) {
  const info = await sharp(film).metadata()
  assert.deepEqual([info.width, info.height, info.pages, info.loop, info.hasAlpha], [width, height, frames, 1, true])
  assert.deepEqual(info.delay, Array.from({ length: frames }, (_, i) => duration(i)))
  assert.equal(info.delay.reduce((sum, ms) => sum + ms, 0), 6000)
  const bytes = width * height * 4
  for (let page = 0; page < frames; page += 30) {
    const decoded = await sharp(film, { page, pages: 30 }).ensureAlpha().raw().toBuffer()
    assert.equal(decoded.length, bytes * 30)
    if (!page) assert.equal(decoded[3], 0, 'Transparent water margin')
    if (page === frames - 30) {
      const last = decoded.subarray(-bytes)
      for (let i = lockup - 1 - page; i < 29; i++) {
        assert.ok(decoded.subarray(i * bytes, (i + 1) * bytes).equals(last), 'The brand hold must be stable')
      }
      assert.equal(last[3], 0)
      const expected = await sharp(mark).ensureAlpha().raw().toBuffer()
      assert.ok(last.equals(expected), 'The final image must match the lossless logo')
      assert.ok(last[4 * (252 * width + 600) + 3] > 250, 'The whale must be visible')
    }
  }
}

function preview(folder, name) {
  const result = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-loop', '1', '-framerate', '30',
    '-i', join(folder, 'ocean.png'), '-framerate', '30', '-start_number', '1', '-i', join(folder, 'frame_%04d.png'),
    '-i', join(art, 'glass-sea-gate.wav'), '-t', '6', '-filter_complex',
    '[0:v][1:v]overlay=shortest=1:format=rgb,format=yuv420p[film]', '-map', '[film]', '-map', '2:a',
    '-c:v', 'libx264', '-crf', '15', '-movflags', '+faststart', '-c:a', 'aac', '-b:a', '192k', join(art, name + '.mp4')],
  { stdio: 'inherit' })
  assert.equal(result.status, 0, 'Preview encoding failed')
}

mkdirSync(runtime, { recursive: true })
const files = new Map()
let total = statSync(join(runtime, 'glass-sea-gate.ogg')).size
for (const [theme, suffix, quality] of [['midnight-abyss', '', 21], ['morning-lagoon', '-light', 23]]) {
  const folder = join(art, 'render', theme)
  const name = 'glass-sea-gate' + suffix
  // Blender records different frame numbers in the PNG metadata even on a hold.
  const encodeMark = frame => sharp(framePath(folder, frame)).resize(width).webp({ lossless: true }).toBuffer()
  const last = await encodeMark(frames)
  for (let i = lockup; i < frames; i++) assert.ok((await encodeMark(i)).equals(last), 'Check the lockup at F' + i)
  // The real vector mark is composed over the poster in Electron. Keeping
  // it separate prevents a second, stationary whale during the sidebar flight.
  const poster = await sharp(join(folder, 'ocean.png')).resize(width).webp({ quality: 83 }).toBuffer()
  const ocean = await sharp(poster).ensureAlpha().raw().toBuffer()
  const film = await finish(await encode(folder, ocean, quality), last)
  await verify(film, last)
  console.log(theme, film.length, 'bytes, 180 RGBA frames, 6000 ms, one play, poster', poster.length)
  assert.ok(film.length <= 1_400_000, 'Animation exceeds 1.4 MB')
  files.set(name + '.webp', film)
  files.set('glass-sea-gate-poster' + suffix + '.webp', poster)
  total += film.length + poster.length
  if (process.argv.includes('--previews')) preview(folder, name)
}
console.log('Runtime bytes including sound', total)
assert.ok(total <= 2_600_000, 'Exceeded total startup budget')
for (const [name, data] of files) {
  const dest = join(runtime, name)
  writeFileSync(dest + '.part', data)
  renameSync(dest + '.part', dest)
}
