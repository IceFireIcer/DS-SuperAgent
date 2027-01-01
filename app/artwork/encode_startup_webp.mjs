// From app/artwork, after render_wait_for_me.py and build_startup_sound.mjs:
// node encode_startup_webp.mjs [--proof | --previews]
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'

const art = import.meta.dirname
const work = join(art, 'render', 'film')
const runtime = join(art, '..', 'assets', 'startup')
const proof = process.argv.includes('--proof')
const width = 1280
const height = 720
const clock = index => Math.round(index * 1000 / 30)
const duration = index => clock(index + 1) - clock(index)
const framePath = (folder, frame) => join(folder, String(frame).padStart(4, '0') + '.png')

// A fixed opaque centre lets WebP predict unchanged water between frames.
// Feather into the same poster at the edges. Keep one camera projection for
// both cuts, including the lossless, transparent SVG hold.
function plate(poster) {
  const pixels = Buffer.from(poster)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const margin = Math.min(x - 218, 1062 - x, y - 72, 616 - y)
      pixels[(y * width + x) * 4 + 3] = Math.min(255, Math.max(0, margin * 5))
    }
  }
  return pixels
}

async function compose(folder, frame, ocean) {
  const shot = await sharp(framePath(folder, frame)).resize(width).raw().toBuffer()
  assert.equal(shot.length, width * height * 4)
  const rgba = Buffer.from(ocean)
  for (let i = 0; i < rgba.length; i += 4) {
    if (!shot[i + 3]) continue
    if (shot[i + 3] > 24) assert.equal(rgba[i + 3], 255, 'Subject left safe area at ' + frame)
    const alpha = shot[i + 3] / 255
    for (let c = i; c < i + 3; c++) rgba[c] = Math.round(ocean[c] + alpha * (shot[c] - ocean[c]))
  }
  return rgba
}

async function encode(folder, ocean, quality, sequence) {
  const ffmpeg = spawn('ffmpeg', ['-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba',
    '-s', '1280x720', '-framerate', '30', '-i', 'pipe:0', '-pix_fmt', 'bgra', '-c:v', 'libwebp_anim',
    '-compression_level', '6', '-quality', String(quality), '-loop', '1', '-f', 'webp', 'pipe:1'],
  { stdio: ['pipe', 'pipe', 'inherit'] })
  const chunks = []
  ffmpeg.stdout.on('data', chunk => chunks.push(chunk))
  const done = once(ffmpeg, 'close')
  try {
    for (const frame of sequence) {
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

async function finish(movie, mark, lockup, frames) {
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

async function verify(film, mark, lockup, frames) {
  const info = await sharp(film).metadata()
  assert.deepEqual([info.width, info.height, info.pages, info.loop, info.hasAlpha], [width, height, frames, 1, true])
  assert.deepEqual(info.delay, Array.from({ length: frames }, (_, i) => duration(i)))
  assert.equal(info.delay.reduce((sum, ms) => sum + ms, 0), clock(frames))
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

// Rasterize the same vector once for all four holds. Sampling a moving
// shutter at the boundary can otherwise change individual edge pixels.
async function signature() {
  const source = readFileSync(join(art, '..', '..', 'logo', 'whale.svg'), 'utf8')
  const scale = width * .12 / 1600
  const top = height * .35 - 945 * scale / 2
  const plane = '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><g transform="translate('
    + width * .44 + ' ' + top + ') scale(' + scale + ')">' + source + '</g></svg>'
  return sharp(Buffer.from(plane), { density: 216 }).resize(width).webp({ lossless: true }).toBuffer()
}

async function lookdev(folder, name) {
  const output = join(art, 'lookdev')
  mkdirSync(output, { recursive: true })
  for (const frame of [24, 45, 76, 105, 132, 165]) {
    await sharp(join(folder, 'ocean.png')).composite([{ input: framePath(folder, frame) }])
      .removeAlpha().png().toFile(join(output, name + '-f' + frame + '.png'))
  }
}

async function preview(folder, name, frames) {
  const full = frames === 180
  const seconds = frames / 30
  const titleFade = full ? 'st=5.5:d=0.18' : 'st=1.56:d=0.12'
  const ink = name.endsWith('-light') ? '#142343' : '#f2f6ff'
  const title = join(folder, 'title.png')
  // Only the MP4 proof needs a raster title. Electron typesets the name and
  // moves the live SVG to the measured sidebar of the user's workspace.
  const branding = '<svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">'
    + '<text x="960" y="542" text-anchor="middle" font-family="Segoe UI, sans-serif" '
    + 'font-weight="650" font-size="76" letter-spacing="-3.42" fill="' + ink + '">DS-SuperAgent</text></svg>'
  await sharp(Buffer.from(branding)).png().toFile(title)
  const filter = [
    '[0:v][1:v]overlay=format=rgb[water]',
    '[2:v]format=rgba,fade=t=in:' + titleFade + ':alpha=1[name]',
    '[water][name]overlay=format=rgb,format=yuv420p[film]',
  ].join(';')
  const loop = ['-loop', '1', '-framerate', '30', '-i']
  const output = join(art, name + '.mp4')
  const temp = join(folder, 'proof.mp4')
  const result = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', ...loop, join(folder, 'ocean.png'),
    '-framerate', '30', '-start_number', '1', '-i', join(folder, '%04d.png'), ...loop, title,
    ...(full ? ['-i', join(work, 'wait-for-me.wav')] : []), '-t', String(seconds),
    '-filter_complex', filter, '-map', '[film]', ...(full ? ['-map', '3:a', '-c:a', 'aac', '-b:a', '192k'] : ['-an']),
    '-c:v', 'libx264', '-qp', '13', '-preset', 'medium', '-force_key_frames', 'expr:gte(n,' + (frames - 9) + ')',
    '-movflags', '+faststart', temp], { stdio: 'inherit' })
  assert.equal(result.status, 0, 'Preview encoding failed')
  renameSync(temp, output)
}

mkdirSync(runtime, { recursive: true })
const mark = await signature()
const files = new Map()
let total = statSync(join(runtime, 'wait-for-me.ogg')).size
for (const suffix of ['', '-light']) {
  const source = join(work, 'intro' + suffix, 'ocean.png')
  const poster = await sharp(source).resize(width).webp({ quality: 89 }).toBuffer()
  const ocean = plate(await sharp(poster).ensureAlpha().raw().toBuffer())
  files.set('wait-for-me-poster' + suffix + '.webp', poster)
  total += poster.length
  for (const cut of ['intro', 'daily']) {
    const daily = cut === 'daily'
    const frames = daily ? 60 : 180
    // The daily swim continues under the title until the 320 ms sidebar flight.
    const lockup = daily ? 50 : 165
    const folder = join(work, cut + suffix)
    const name = 'wait-for-me-' + cut + suffix
    const quality = 86
    if (!daily) await lookdev(folder, name)
    if (proof) {
      const sequence = daily ? [11, 15, 22, 25, 39, 40, 41, 46, 48, 49] : [24, 45, 76, 93, 94, 95, 105, 132, 139, 140, 141, 161]
      const sample = await encode(folder, ocean, quality, sequence)
      const estimate = Math.round(sample.length * (lockup - 1) / sequence.length)
      console.log(name, 'sample', sample.length, 'projection', estimate)
      continue
    }
    const sequence = Array.from({ length: lockup - 1 }, (_, i) => i + 1)
    const film = await finish(await encode(folder, ocean, quality, sequence), mark, lockup, frames)
    await verify(film, mark, lockup, frames)
    console.log(name, film.length, 'bytes,', frames, 'RGBA frames,', clock(frames), 'ms, one play')
    assert.ok(film.length <= 1_400_000, 'Animation exceeds 1.4 MB')
    files.set(name + '.webp', film)
    total += film.length
    if (process.argv.includes('--previews')) await preview(folder, name, frames)
  }
}
if (!proof) {
  console.log('Runtime bytes including sound', total)
  assert.ok(total <= 2_600_000, 'Exceeded total startup budget')
  for (const [name, data] of files) {
    const dest = join(runtime, name)
    writeFileSync(dest + '.part', data)
    renameSync(dest + '.part', dest)
  }
}
