#!/bin/sh
# Runs dsh web as the node user. The container is the sandbox boundary, so the
# image offers only the danger-full-access preset (see docker.patch.yml).
set -eu

PUID=${PUID:-1000}
PGID=${PGID:-1000}
groupmod -o -g "$PGID" node
usermod -o -u "$PUID" node

export HOME=/home/node DSH_HOME=/data DS_SUPERAGENT_WORKSPACE=/workspace
mkdir -p /data
mkdir -p /workspace

# DSH refuses wildcard listens because full-access agents are otherwise exposed
# to the network. Bind the first concrete interface instead; Docker's publish
# rule remains the host-side network boundary.
# DSH_LISTEN_PORT only matters with network_mode: host — published ports
# always map to 3080 inside.
HOST=${DSH_HOST:-auto}
if [ "$HOST" = auto ]; then
  HOST=$(node -e '
    const os = require("node:os")
    const all = Object.values(os.networkInterfaces()).flat()
    const own = os.networkInterfaces().eth0 ?? []
    const selected = [...own, ...all].find(item => item?.family === "IPv4" && !item.internal)
    process.stdout.write(selected?.address ?? "127.0.0.1")
  ')
fi
LISTEN_PORT=${DSH_LISTEN_PORT:-3080}
node -e 'process.exit(require("node:net").isIP(process.argv[1]) === 0 ? 1 : 0)' "$HOST" \
  || { echo "entrypoint: DSH_HOST must be a concrete IPv4 or IPv6 address (got '$HOST')" >&2; exit 1; }
case "$HOST" in
  0.0.0.0|::) echo "entrypoint: DSH_HOST cannot be a wildcard address" >&2; exit 1 ;;
esac
case "$LISTEN_PORT" in
  ''|*[!0-9]*) echo "entrypoint: DSH_LISTEN_PORT must be a port number (got '$LISTEN_PORT')" >&2; exit 1 ;;
esac

# The Host resolves directory registrations and restored selections to real
# paths before checking this list. Debian's /bin, /lib etc. alias /usr.
DS_SUPERAGENT_PROTECTED_PATHS=$(node -e '
  const fs = require("node:fs")
  let configured
  try { configured = JSON.parse(process.env.DS_SUPERAGENT_PROTECTED_PATHS ?? "[]") } catch {}
  if (!Array.isArray(configured) || !configured.every(path => typeof path === "string" && require("node:path").isAbsolute(path))) {
    console.error("entrypoint: DS_SUPERAGENT_PROTECTED_PATHS requires a JSON array of absolute paths.")
    process.exit(1)
  }
  const system = fs.readdirSync("/", { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== "workspace")
    .map(entry => "/" + entry.name)
  const roots = [...new Set([...system, ...configured])]
  if (roots.length > 16 || fs.realpathSync("/workspace") !== "/workspace") {
    console.error("entrypoint: mount projects under /workspace. The Host supports up to 16 protected roots.")
    process.exit(1)
  }
  process.stdout.write(JSON.stringify(roots))
')
export DS_SUPERAGENT_PROTECTED_PATHS

# Reject a legacy or interrupted volume before changing its ownership. Read
# only the documented profile manifest, without loading any persisted code.
node --input-type=module - <<'PREFLIGHT'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

const profile = '/data/profiles/web'
const product = 'ds-superagent'
const stat = path => lstatSync(path, { throwIfNoEntry: false })
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

function stop(reason) {
  console.error('entrypoint: ' + reason)
  console.error('entrypoint: stop the Host and restore the matching profile backup or choose a new DATA_DIR. Keep /data and /workspace together.')
  process.exit(1)
}

function checkProfile(directory) {
  const path = join(directory, 'package.json')
  if (!stat(path)?.isFile()) stop('Missing or linked Web profile manifest in ' + directory)
  let pkg
  try { pkg = readJson(path) } catch { stop('Invalid Web profile manifest in ' + directory) }
  if (!pkg?.dependencies?.[product]) stop('This profile predates the R5 product or has no ds-superagent dependency.')
  const bundles = pkg.dsh?.profile?.bundles
  const required = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', product]
  if (!Array.isArray(bundles) || !required.every(name => bundles.includes(name))) {
    stop('Enable the base, Web and ds-superagent bundles in the original profile before upgrading.')
  }
}

const profiles = dirname(profile)
if (stat(profiles) && !stat(profiles).isDirectory()) stop('The profiles directory must be local to /data.')
const existing = stat(profile)
if (existing && !existing.isDirectory()) stop('The Web profile must be a directory inside /data.')
if (!existing && readdirSync('/data').some(name => !['cordis.patch.yml', '.env', 'lost+found', '.gitkeep'].includes(name))) {
  stop('Existing data has no Web profile. Check /data/.ds-superagent-upgrade-*/previous before restarting.')
}
checkProfile('/opt/dsh-template/profiles/web')
if (existing) checkProfile(profile)
PREFLIGHT

# Existing profiles and restored backups can belong to a previous PUID/PGID.
# Do not follow links into workspace shares or descend into other filesystems.
find -P /data -xdev \( ! -uid "$PUID" -o ! -gid "$PGID" \) \
  -exec chown -h node:node -- {} +

# Only claim an empty /workspace; a populated share keeps its owners.
if [ -z "$(ls -A /workspace)" ]; then
  chown node:node /workspace
fi

# Prepare the image-owned dependencies as the service user. Never run a
# package manager or a persisted profile's lifecycle scripts as root.
gosu node node --input-type=module - <<'NODE'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'

const template = '/opt/dsh-template/profiles/web'
const profile = '/data/profiles/web'
const product = 'ds-superagent'
const receipt = '.ds-superagent-image.json'
const stat = path => lstatSync(path, { throwIfNoEntry: false })
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const sha = data => createHash('sha256').update(data).digest('hex')

function stop(reason) {
  console.error('entrypoint: ' + reason)
  console.error('entrypoint: stop the Host and restore the matching profile backup or choose a new DATA_DIR. Keep /data and /workspace together.')
  process.exit(1)
}

// npm versions are reused by development builds. Compare the shipped code,
// including nested Host modules, and the actual public client export.
function identity(dir) {
  if (!stat(join(dir, 'node_modules'))?.isDirectory()) throw new Error('Missing local installation')
  const resolve = createRequire(join(dir, 'package.json')).resolve
  const root = dirname(realpathSync(resolve('ds-superagent/package.json')))
  if (!root.startsWith(dir + '/node_modules/')) throw new Error('External product link')
  const pkg = readJson(join(root, 'package.json'))
  const client = realpathSync(resolve('ds-superagent/client'))
  if (pkg.name !== product || typeof pkg.version !== 'string' || !/^[0-9]+[.][0-9]+[.][0-9]+[-+.\w]*$/u.test(pkg.version) ||
      client !== join(root, 'dsh/client.js') || realpathSync(resolve(product)) !== join(root, 'dist/index.js')) {
    throw new Error('Invalid product exports')
  }
  const hash = createHash('sha256')
  function add(path) {
    const file = join(root, path)
    const info = lstatSync(file)
    if (info.isDirectory()) {
      for (const entry of readdirSync(file).sort()) add(join(path, entry))
    } else if (info.isFile()) {
      hash.update(path).update('\0').update(sha(readFileSync(file)))
    } else throw new Error('Unexpected link in product files')
  }
  for (const path of ['package.json', 'cordis.patch.yml', 'dist', 'dsh']) add(path)
  return { version: pkg.version, host: hash.digest('hex'), client: sha(readFileSync(client)),
    lock: sha(readFileSync(join(dir, 'pnpm-lock.yaml'))) }
}

function prepare() {
  const image = readJson(join(template, 'package.json'))
  const expected = identity(template)
  const dsh = execFileSync('dsh', ['--version'], { encoding: 'utf8' }).match(/\d+\.\d+\.\d+[-+.\w]*/u)?.[0]
  if (!dsh || dsh !== readJson(join(template, 'node_modules/ds-superagent/package.json')).peerDependencies['@deepseek-ai/dsh-agent']) {
    stop('The image DSH version does not match the product peers.')
  }
  console.log('entrypoint: image ' + JSON.stringify({ dsh, ...expected }))
  const profiles = dirname(profile)
  const current = stat(profile) && readJson(join(profile, 'package.json'))
  let prior
  if (current) {
    try { prior = identity(profile) } catch { /* A partial install needs the complete image graph. */ }
    if (isDeepStrictEqual(prior, expected) && current.dependencies[product] === image.dependencies[product]) {
      return { dsh, ...prior }
    }
    console.log('entrypoint: previous product ' + JSON.stringify(prior ?? { version: 'incomplete' }))
    const extra = ['dependencies', 'devDependencies', 'optionalDependencies'].some(field =>
      Object.keys(current[field] ?? {}).some(name => !Object.hasOwn(image[field] ?? {}, name)))
    if (extra) stop('Extra profile dependencies require a manual upgrade. Back up the volume and remove or migrate those plugins first.')
  }

  const upgrade = mkdtempSync('/data/.ds-superagent-upgrade-')
  const next = join(upgrade, 'next')
  const previous = join(upgrade, 'previous')
  console.log('entrypoint: preparing Web profile in ' + upgrade)
  let candidate
  try {
    if (current) {
      // Record the old and target identities before copying any large files.
      writeFileSync(join(upgrade, 'versions.json'), JSON.stringify({ previous: prior ?? null, target: { dsh, ...expected } }) + '\n')
      const managed = new Set(['node_modules', 'pnpm-lock.yaml', 'package.json', receipt])
      cpSync(profile, next, { recursive: true, verbatimSymlinks: true,
        filter: path => !managed.has(relative(profile, path)) })
      // Keep profile settings and bundle order. Only the dependency reference
      // and its matching lock and installation come from the CLI-built image.
      writeFileSync(join(next, 'package.json'), JSON.stringify({ ...current, dependencies: image.dependencies }, null, 2) + '\n', { mode: 0o600 })
      execFileSync('cp', ['-a', '--no-preserve=ownership', join(template, 'node_modules'), join(template, 'pnpm-lock.yaml'), next])
    } else {
      execFileSync('cp', ['-a', '--no-preserve=ownership', template, next])
      chmodSync(next, 0o700)
      if (stat(join(next, 'cordis.patch.yml'))?.isFile()) chmodSync(join(next, 'cordis.patch.yml'), 0o600)
    }
    chmodSync(join(next, 'package.json'), 0o600)
    candidate = identity(next)
    if (!isDeepStrictEqual(candidate, expected)) throw new Error('Staged product verification failed')
    writeFileSync(join(next, receipt), JSON.stringify({ dsh, ...candidate }) + '\n', { flag: 'wx', mode: 0o600 })
    mkdirSync(profiles, { recursive: true })
    if (current) renameSync(profile, previous)
    try { renameSync(next, profile) } catch (error) {
      if (current) renameSync(previous, profile)
      throw error
    }
  } catch (error) {
    // Clean up only this attempt's unpublished copy. Keep versions.json and
    // any previous profile even if the rollback itself could not finish.
    rmSync(next, { recursive: true, force: true })
    throw error
  }
  if (current) console.log('entrypoint: previous Web profile retained at ' + previous)
  else rmdirSync(upgrade)
  return { dsh, ...candidate }
}

try {
  console.log('entrypoint: Web profile ' + JSON.stringify(prepare()))
} catch (error) {
  stop('Web profile preparation failed (' + (error.code ?? 'invalid installation') + '). Inspect /data/.ds-superagent-upgrade-* for recovery.')
}
NODE

# The webserver row's whole config is replaced by a patch, so its bundle values
# (compression on this dsh release) are restated literally.
cat > /tmp/listen.patch.yml <<EOF
- id: webserver
  config:
    host: "$HOST"
    port: $LISTEN_PORT
    compression: gzip
    compressionLevel: 1
    compressionThresholdBytes: 1024
EOF

# --patch is a dsh option and must precede the app's own flags.
set -- dsh --profile web \
  --patch /opt/ds-superagent/docker.patch.yml --patch /tmp/listen.patch.yml \
  --no-open "$@"

if [ -n "${DSH_TRUSTED_HOST:-}" ]; then
  old_ifs=$IFS
  IFS=','
  for trusted in $DSH_TRUSTED_HOST; do
    [ -n "$trusted" ] && set -- "$@" --trusted-host "$trusted"
  done
  IFS=$old_ifs
fi
cd /workspace
exec gosu node "$@"
