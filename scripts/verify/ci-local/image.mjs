// The ci-local image: tag derivation and build, shared by ci-local.mjs and the image probe.
// Kept apart from ci-local.mjs because importing that file runs main().
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// Builds the image when its tag (a hash of the Dockerfile + pnpm version) is not present yet.
export function ensureImage(repo, { log = () => {} } = {}) {
  const pm = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).packageManager || ''
  const pnpm = (pm.match(/^pnpm@([0-9.]+)/) || [])[1]
  if (!pnpm) throw new Error('package.json has no pnpm packageManager')
  const dockerfile = fs.readFileSync(path.join(HERE, 'Dockerfile'), 'utf8')
  const tag = `gremion-ci-local:${createHash('sha256').update(dockerfile + pnpm).digest('hex').slice(0, 12)}`
  if (spawnSync('docker', ['image', 'inspect', tag], { stdio: 'ignore' }).status !== 0) {
    log(`building ${tag} (pnpm ${pnpm})`)
    const r = spawnSync('docker', ['build', '-q', '-t', tag, '--build-arg', `PNPM_VERSION=${pnpm}`, '-f', path.join(HERE, 'Dockerfile'), HERE], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    if (r.status !== 0) throw new Error(`docker build failed: ${(r.stderr || r.error || '').toString().trim().slice(-800)}`)
  }
  return tag
}
