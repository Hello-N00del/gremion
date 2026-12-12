// ci-local: the pure parts (workflow parsing, expressions, step scripts, the changes filter).
// Docker-backed runs are exercised by ci-local.docker.test.mjs, which skips under CI.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  parseWorkflow, gateJobs, expandJob, substitute, shellFor, stepPlan, USES_MAP,
  changesPatterns, changesDecision, jobScript, verifyMarkers,
} from './lib.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CI = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')
const ctx = { sha: 'a'.repeat(40), base: 'b'.repeat(40), workspace: '/w', temp: '/tmp/runner' }

test('gateJobs lists the Verify gate needs without the changes filter', () => {
  const wf = parseWorkflow(CI)
  const jobs = gateJobs(wf)
  assert.ok(jobs.includes('lint') && jobs.includes('docker-build') && jobs.includes('verify-census'))
  assert.ok(!jobs.includes('changes'))
})

test('expandJob turns a matrix include into one sub-job per entry with matrix values', () => {
  const job = { strategy: { matrix: { include: [{ name: 'a', dockerfile: 'x/Dockerfile' }, { name: 'b', dockerfile: 'y/Dockerfile' }] } }, steps: [] }
  const subs = expandJob('docker-build', job)
  assert.deepEqual(subs.map((s) => s.id), ['docker-build[a]', 'docker-build[b]'])
  assert.equal(subs[1].matrix.dockerfile, 'y/Dockerfile')
  assert.deepEqual(expandJob('lint', { steps: [] }).map((s) => s.id), ['lint'])
})

test('substitute resolves the supported expressions and throws on anything else', () => {
  const s = substitute('docker build -f ${{ matrix.dockerfile }} ${{ github.sha }} ${{runner.temp}} ${{ github.event.pull_request.base.sha }}', { ...ctx, matrix: { dockerfile: 'd/F' } })
  assert.equal(s, `docker build -f d/F ${ctx.sha} /tmp/runner ${ctx.base}`)
  assert.throws(() => substitute('${{ secrets.TOKEN }}', ctx), /unsupported expression/)
  assert.throws(() => substitute('${{ matrix.nope }}', { ...ctx, matrix: {} }), /unsupported expression/)
})

test('shellFor follows GitHub: default bash -e, explicit bash adds pipefail, others refused', () => {
  assert.deepEqual(shellFor(undefined), ['bash', '-e'])
  assert.deepEqual(shellFor('bash'), ['bash', '--noprofile', '--norc', '-eo', 'pipefail'])
  assert.throws(() => shellFor('pwsh'), /unsupported shell/)
})

test('stepPlan maps uses: through USES_MAP and refuses an unmapped action', () => {
  assert.equal(stepPlan({ uses: 'actions/checkout@abc' }, ctx).action, 'checkout')
  assert.equal(stepPlan({ uses: 'actions/upload-artifact@abc', if: "${{ always() && steps.verify.outcome != 'skipped' }}" }, ctx).action, 'skip')
  assert.equal(stepPlan({ uses: 'gitleaks/gitleaks-action@abc' }, ctx).action, 'run')
  assert.throws(() => stepPlan({ uses: 'someone/else@v1' }, ctx), /unmapped action/)
  assert.throws(() => stepPlan({ run: 'echo', if: 'steps.x.outputs.y' }, ctx), /unsupported if/)
  assert.deepEqual(stepPlan({ run: 'echo', if: "${{ !cancelled() && steps.verify.outcome != 'skipped' }}" }, ctx).cond, { afterFailure: true, needsRan: ['verify'] })
  assert.equal(stepPlan({ run: 'echo hi', if: "github.event_name == 'pull_request'" }, ctx).action, 'run')
})

test('every uses: in a gate job is mapped (parity with ci.yml)', () => {
  const wf = parseWorkflow(CI)
  for (const j of gateJobs(wf)) for (const s of wf.jobs[j].steps || []) {
    if (s.uses) assert.ok(USES_MAP[s.uses.split('@')[0]], `${j}: unmapped ${s.uses}`)
  }
})

test('changesPatterns reads both filter patterns from ci.yml, never a hand copy', () => {
  const p = changesPatterns(parseWorkflow(CI))
  assert.ok(p.docker instanceof RegExp && p.census instanceof RegExp)
  assert.ok(p.docker.test('services/kernel-api/Dockerfile'))
  assert.ok(p.census.test('compose/docker-compose.yml') || p.census.test('infra/host/x.env'))
})

test('a docs-only diff skips docker-build and census and records why', () => {
  const d = changesDecision(parseWorkflow(CI), ['docs/a.md', 'README.md'])
  assert.equal(d.docker, false)
  assert.equal(d.census, false)
  const d2 = changesDecision(parseWorkflow(CI), ['services/kernel-api/src/x.ts'])
  assert.equal(d2.docker, true)
})

test('jobScript runs steps in order, skips later steps after a failure unless their if allows, and marks each step', () => {
  const sh = jobScript({ id: 'lint', job: { steps: [{ name: 'one', run: 'echo 1' }, { uses: 'actions/upload-artifact@x' }, { name: 'two', run: 'echo 2', 'working-directory': 'sub' }] }, matrix: {} }, ctx)
  assert.match(sh.main, /ci-local step 1 one/)
  assert.match(sh.main, /ci-local skip 2/)
  assert.match(sh.main, /cd "\/w\/sub"/)
  assert.equal(Object.keys(sh.steps).length, 2)
  assert.match(sh.main, /job-failed step=/)
})

test('the mirror understands every step of every gate job in the current ci.yml', () => {
  const wf = parseWorkflow(CI)
  let n = 0
  for (const j of gateJobs(wf)) for (const sub of expandJob(j, wf.jobs[j])) {
    const s = jobScript(sub, ctx)
    assert.match(s.main, /ci-local job-ok/)
    n++
  }
  assert.ok(n >= 14, `only ${n} sub-jobs`)
})

test('a mapped action keeps only the env keys it declares (no secrets reach the mirror)', () => {
  const p = stepPlan({ uses: 'gitleaks/gitleaks-action@x', env: { GITHUB_TOKEN: '${{ secrets.GITHUB_TOKEN }}', GITLEAKS_CONFIG: '.gitleaks.toml' } }, ctx)
  assert.deepEqual(p.env, { GITLEAKS_CONFIG: '.gitleaks.toml' })
})

test('fail closed: a step label with ${{ }}, $( ) or backticks is printed literally and the step still runs', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync, existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { spawnSync } = await import('node:child_process')
  const dir = mkdtempSync(path.join(tmpdir(), 'ci-local-'))
  const p = (x) => path.join(dir, x).split(path.sep).join('/')
  mkdirSync(p('w')); mkdirSync(p('steps'))
  const sh = jobScript({ id: 't', matrix: { name: 'm1' }, job: { steps: [
    { name: 'Build ${{ matrix.name }} image $(touch pwned) `touch pwned2`', run: 'touch built' },
  ] } }, { ...ctx, workspace: p('w'), temp: p('tmp'), stepsDir: p('steps') })
  for (const [f, body] of Object.entries(sh.steps)) writeFileSync(p(`steps/${f}`), body)
  writeFileSync(p('job.sh'), sh.main)
  const r = spawnSync('bash', [p('job.sh')], { cwd: p('w'), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(existsSync(p('w/built')), true, 'the step ran')
  assert.equal(existsSync(p('w/pwned')) || existsSync(p('w/pwned2')), false, 'the label was not executed')
  assert.equal(r.stderr, '')
})

test('fail closed: verifyMarkers rejects a job whose run steps lack end markers, even with job-ok', () => {
  const plan = [{ n: 1, run: false }, { n: 2, run: true }, { n: 3, run: true }]
  assert.equal(verifyMarkers('::ci-local skip 1 checkout\n::ci-local job-ok\n', plan).ok, false)
  assert.equal(verifyMarkers('::ci-local step 2 a\n::ci-local end 2 rc=0\n::ci-local step 3 b\n::ci-local end 3 rc=0\n::ci-local job-ok\n', plan).ok, true)
  assert.equal(verifyMarkers('::ci-local step 2 a\n::ci-local end 2 rc=0\n::ci-local skip 3 after-failure: b\n::ci-local job-ok\n', plan).ok, false, 'skipped after failure is not ok')
})

test('generated script: a failure skips normal steps, runs always() steps, and fails the job', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { spawnSync } = await import('node:child_process')
  const dir = mkdtempSync(path.join(tmpdir(), 'ci-local-'))
  const p = (x) => path.join(dir, x).split(path.sep).join('/')
  mkdirSync(p('w')); mkdirSync(p('steps'))
  const sh = jobScript({ id: 't', matrix: {}, job: { steps: [
    { name: 'boom', run: 'exit 3' },
    { name: 'normal', run: 'touch normal-ran' },
    { name: 'cleanup', run: 'touch cleanup-ran', if: 'always()' },
  ] } }, { ...ctx, workspace: p('w'), temp: p('tmp'), stepsDir: p('steps') })
  for (const [f, body] of Object.entries(sh.steps)) writeFileSync(p(`steps/${f}`), body)
  writeFileSync(p('job.sh'), sh.main)
  const r = spawnSync('bash', [p('job.sh')], { encoding: 'utf8' })
  assert.equal(r.status, 1)
  assert.match(r.stdout, /job-failed step=1/)
  assert.match(r.stdout, /skip 2 after-failure/)
  const { existsSync } = await import('node:fs')
  assert.equal(existsSync(p('w/normal-ran')), false)
  assert.equal(existsSync(p('w/cleanup-ran')), true)
})
