// The ci-local image: tag derivation and build, shared by ci-local.mjs and the image probe.
// Kept apart from ci-local.mjs because importing that file runs main().
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// The tag hashes every file of the build context (names and contents, sorted) plus the pnpm version,
// so an edit to anything the Dockerfile can COPY (dind-start.sh) builds a new image instead of
// silently reusing a stale one. Length-prefixed so bytes moved between files change the hash.
export function imageTag(files, pnpm) {
  const h = createHash('sha256')
  for (const [name, body] of [...files].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const b = Buffer.from(body)
    h.update(`${name}\0${b.length}\0`).update(b)
  }
  h.update(`pnpm\0${pnpm}`)
  return `gremion-ci-local:${h.digest('hex').slice(0, 12)}`
}

function contextFiles(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((d) => {
    const r = rel ? `${rel}/${d.name}` : d.name
    return d.isDirectory() ? contextFiles(dir, r) : [[r, fs.readFileSync(path.join(dir, r))]]
  })
}

// Builds the image when its tag (imageTag over the build context) is not present yet.
export function ensureImage(repo, { log = () => {} } = {}) {
  const pm = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).packageManager || ''
  const pnpm = (pm.match(/^pnpm@([0-9.]+)/) || [])[1]
  if (!pnpm) throw new Error('package.json has no pnpm packageManager')
  const tag = imageTag(contextFiles(HERE), pnpm)
  if (spawnSync('docker', ['image', 'inspect', tag], { stdio: 'ignore' }).status !== 0) {
    log(`building ${tag} (pnpm ${pnpm})`)
    const r = spawnSync('docker', ['build', '-q', '-t', tag, '--build-arg', `PNPM_VERSION=${pnpm}`, '-f', path.join(HERE, 'Dockerfile'), HERE], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    if (r.status !== 0) throw new Error(`docker build failed: ${(r.stderr || r.error || '').toString().trim().slice(-800)}`)
  }
  return tag
}
