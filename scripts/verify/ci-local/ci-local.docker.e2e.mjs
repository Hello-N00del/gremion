// ci-local against Docker: runs the real lint job of the current commit. Slow (image build,
// pnpm install). Deliberately NOT named *.test.mjs: the unit suite discovers scripts/**/*.test.mjs
// and fails ungranted skips, and CI has no docker-in-docker. Run it by hand:
//   node --test scripts/verify/ci-local/ci-local.docker.e2e.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('./ci-local.mjs', import.meta.url))
const noDocker = spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0
const skip = noDocker ? 'no docker daemon' : false

test('runs the lint job of HEAD and reports per-job results', { skip, timeout: 40 * 60000 }, () => {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT // a nested node --test would report into this run
  const r = spawnSync(process.execPath, [CLI, '--jobs', 'lint', '--parallel', '1'], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 })
  const last = r.stdout.trim().split('\n').pop()
  assert.match(last, /^\{/, `ci-local printed no JSON (exit ${r.status}): ${r.stderr.slice(-2000)}`)
  const out = JSON.parse(last)
  assert.equal(out.error, undefined, `ci-local could not run: ${out.error}`)
  assert.equal(out.jobs.length, 1, r.stderr.slice(-2000))
  assert.equal(out.jobs[0].job, 'lint')
  assert.ok(existsSync(out.jobs[0].log))
  assert.equal(out.jobs[0].pass, true, `lint failed at ${out.jobs[0].failedStep}; log ${out.jobs[0].log}`)
  assert.equal(r.status, 0)
})
