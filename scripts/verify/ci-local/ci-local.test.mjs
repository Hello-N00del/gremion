// ci-local: the pure parts (workflow parsing, expressions, step scripts, the changes filter).
// Docker-backed runs are exercised by ci-local.docker.e2e.mjs, run by hand.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  parseWorkflow, gateJobs, expandJob, substitute, shellFor, stepPlan, USES_MAP,
  changesPatterns, changesDecision, jobScript, verifyMarkers,
  jobRunArgs, cloneScript, cacheVolumeFor,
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

test('each job gets its own Docker daemon: privileged, no host socket, no host network, slot cache at /var/lib/docker', () => {
  const a = jobRunArgs({ name: 'n', image: 'img', srcVol: 'src', jobDir: '/tmp/j', cacheVol: 'ci-local-dind-slot1', storeVol: 'store' })
  const s = a.join(' ')
  assert.ok(a.includes('--privileged'))
  assert.doesNotMatch(s, /docker\.sock/)
  assert.doesNotMatch(s, /--network host/)
  assert.match(s, /type=volume,src=ci-local-dind-slot1,dst=\/var\/lib\/docker/)
  const cmd = a[a.length - 1]
  assert.ok(cmd.indexOf('ci-local-dind') >= 0 && cmd.indexOf('ci-local-dind') < cmd.indexOf('bash /ci/job.sh'), cmd)
  assert.match(cmd, /exit "?\$rc"?/)
})

test('without a slot cache the daemon gets a throwaway data root, never the host one', () => {
  const s = jobRunArgs({ name: 'n', image: 'img', srcVol: 'src', jobDir: '/tmp/j', cacheVol: null, storeVol: 'store' }).join(' ')
  assert.doesNotMatch(s, /src=ci-local-dind/)
  assert.match(s, /type=volume,dst=\/var\/lib\/docker/)
})

test('cacheVolumeFor reuses one data root per pool slot and refuses one another run is using', () => {
  assert.equal(cacheVolumeFor(0, new Set()), 'ci-local-dind-slot0')
  assert.equal(cacheVolumeFor(2, new Set()), 'ci-local-dind-slot2')
  assert.equal(cacheVolumeFor(1, new Set(['ci-local-dind-slot1'])), null)
})

test('the clone has origin/main at the given sha and the commit checked out detached', () => {
  const s = cloneScript({ sha: 'a'.repeat(40), originMain: 'c'.repeat(40) })
  assert.match(s, new RegExp('update-ref refs/remotes/origin/main ' + 'c'.repeat(40)))
  assert.match(s, new RegExp('checkout -q --detach ' + 'a'.repeat(40)))
  assert.throws(() => cloneScript({ sha: 'a; rm -rf /', originMain: 'c'.repeat(40) }))
})

test('the image carries what ubuntu-latest has and the jobs rely on: kubectl, iptables for dockerd, the dind starter', () => {
  const d = readFileSync(new URL('./Dockerfile', import.meta.url), 'utf8')
  assert.match(d, /KUBECTL_VERSION=v\d+\.\d+\.\d+/)
  assert.match(d, /dl\.k8s\.io\/release\/\$\{KUBECTL_VERSION\}\/bin\/linux\/amd64\/kubectl/)
  assert.match(d, /\biptables\b/)
  assert.match(d, /\bopenssh-client\b/, "ubuntu-latest ships ssh-keygen; the host bats tests generate keys with it")
  assert.match(d, /COPY dind-start\.sh \/usr\/local\/bin\/ci-local-dind/)
})

test('every curl download in the image is written to a file and checked against a pinned sha256', () => {
  const df = readFileSync(new URL('./Dockerfile', import.meta.url), 'utf8').replace(/\\\r?\n/g, ' ')
  const runs = df.split('\n').filter((l) => l.startsWith('RUN ') && /\bcurl -/.test(l))
  assert.equal(runs.length, 4, 'node, gitleaks, kubectl and the Docker apt key')
  for (const run of runs) {
    for (const curl of run.split('&&').filter((c) => /\bcurl -/.test(c))) {
      const out = curl.match(/\s-(?:[A-Za-z]*o)\s+(\S+)/)?.[1]
      assert.ok(out, `not saved to a file, so never checked: ${curl.trim()}`)
      const sum = run.match(new RegExp(`echo "\\$\\{([A-Z0-9_]+)\\}  ${out.replace(/[.]/g, '\\.')}" \\| sha256sum -c -`))
      assert.ok(sum, `no sha256 check of ${out}`)
      assert.match(df, new RegExp(`^ARG ${sum[1]}=[0-9a-f]{64}$`, 'm'))
    }
  }
})

test('jobVerdict: a timeout is never a pass and names the step; other failures name theirs', async () => {
  const { jobVerdict, signalExitCode } = await import('./lib.mjs')
  const markers = [{ n: 1, run: true }, { n: 2, run: true }]
  const steps = [{ name: 'install' }, { run: 'x' }]
  const green = '::ci-local end 1 rc=0\n::ci-local end 2 rc=0\n::ci-local job-ok\n'
  const v = (o) => jobVerdict({ code: 0, text: green, markers, steps, timeoutMs: 120000, ...o })
  assert.deepEqual(v({}), { pass: true })
  assert.deepEqual(v({ timedOut: true }), { pass: false, timedOut: true, failedStep: 'timed out after 2 min' })
  assert.deepEqual(v({ timedOut: true, code: 137, text: '::ci-local step 1 install\n' }), { pass: false, timedOut: true, failedStep: 'timed out after 2 min, at: install' })
  assert.deepEqual(v({ code: 1, text: '::ci-local end 1 rc=0\n::ci-local end 2 rc=3\n::ci-local job-failed step=2\n' }), { pass: false, failedStep: 'step 2' })
  assert.deepEqual(v({ text: '::ci-local job-ok\n' }), { pass: false, failedStep: 'install (no end marker: the step did not run to completion)' })
  assert.deepEqual(v({ code: 125 }), { pass: false, failedStep: 'container exit 125' })
  assert.deepEqual([signalExitCode('SIGINT'), signalExitCode('SIGTERM')], [130, 143])
})

test('the image pins the Docker ubuntu-latest has (28.0.4, compose 2.38.2, buildx 0.39.1) from Docker\'s signed apt repo, not Ubuntu\'s docker.io', () => {
  const d = readFileSync(new URL('./Dockerfile', import.meta.url), 'utf8')
  // Ubuntu's docker.io (29.1.3) fails a digest-pinned type=image mount with "file name too long",
  // which ubuntu-latest's 28.0.4 handles; the observability stack's tempo probe mount needs it.
  const code = d.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n')
  assert.doesNotMatch(code, /\bdocker\.io\b/, 'no Ubuntu docker.io package')
  assert.match(d, /DOCKER_VERSION=28\.0\.4\b/)
  assert.match(d, /COMPOSE_VERSION=2\.38\.2\b/)
  assert.match(d, /BUILDX_VERSION=0\.39\.1\b/)
  assert.match(d, /download\.docker\.com\/linux\/ubuntu/)
  assert.match(d, /signed-by=/)
  assert.match(d, /docker-ce=5:\$\{DOCKER_VERSION\}/)
  assert.match(d, /docker-ce-cli=5:\$\{DOCKER_VERSION\}/)
  assert.match(d, /docker-compose-plugin=\$\{COMPOSE_VERSION\}/)
  assert.match(d, /docker-buildx-plugin=\$\{BUILDX_VERSION\}/)
})

test('the job runs as runner (uid 1001) like ubuntu-latest: dind and cleanup stay root, copy and job.sh drop via setpriv', () => {
  const cmd = jobRunArgs({ name: 'n', image: 'img', srcVol: 'src', jobDir: '/tmp/j', cacheVol: null, storeVol: 'store' }).at(-1)
  const drop = cmd.indexOf('setpriv --reuid=1001 --regid=1001 --init-groups')
  assert.ok(drop > cmd.indexOf('ci-local-dind') && cmd.indexOf('ci-local-dind') >= 0, cmd)
  // the dropped part: from setpriv to the rc capture; it holds the copy and the job, not the cleanup
  const dropped = cmd.slice(drop, cmd.indexOf('rc=$?'))
  assert.match(dropped, /cp -a[^;&]*\/src\/w\/\. \/w\//)
  assert.match(dropped, /bash \/ci\/job\.sh/)
  assert.match(dropped, /HOME=\/home\/runner/)
  assert.match(dropped, /USER=runner/)
  assert.match(dropped, /LOGNAME=runner/)
  assert.doesNotMatch(dropped, /docker (ps|images|volume)/)
  assert.ok(cmd.indexOf('docker ps -aq') > cmd.indexOf('rc=$?'), 'cleanup runs after the job, as root')
  assert.doesNotMatch(cmd, /\b(su|sudo|runuser)\b/)
  assert.match(cmd, /exit "\$rc"$/)
})

test('a failing dind start still ends in a non-zero exit, never an empty rc', () => {
  const cmd = jobRunArgs({ name: 'n', image: 'img', srcVol: 'src', jobDir: '/tmp/j', cacheVol: null, storeVol: 'store' }).at(-1)
  assert.match(cmd, /^rc=1; /)
})

test('the image has the runner user: uid 1001, docker group, passwordless sudo, user-local bin on PATH, owned /w and /pnpm-store, no USER directive', () => {
  const d = readFileSync(new URL('./Dockerfile', import.meta.url), 'utf8')
  assert.match(d, /useradd[^\n]*--uid 1001[^\n]*runner|useradd[^\n]*-u 1001[^\n]*runner/s)
  assert.match(d, /groupadd[^\n]*--gid 1001 runner|groupadd[^\n]*-g 1001 runner/)
  assert.match(d, /--groups docker|-G docker/)
  assert.match(d, /runner ALL=\(ALL\) NOPASSWD:ALL/)
  assert.match(d, /chmod 0440 \/etc\/sudoers\.d\/runner/)
  assert.match(d, /env_keep \+= "DEBIAN_FRONTEND"/)
  assert.match(d, /^ENV PATH=\/home\/runner\/\.local\/bin:/m)
  assert.match(d, /chown[^\n]*runner:runner[^\n]*\/w\b/)
  assert.match(d, /chown[^\n]*runner:runner[^\n]*\/pnpm-store/)
  assert.doesNotMatch(d, /^USER\b/m)
  assert.doesNotMatch(d, /\\n/, 'a literal backslash-n in a Dockerfile once broke this image')
})

test('ci-local.mjs uses the runner-owned pnpm store volume, not the old root-owned one', () => {
  const m = readFileSync(new URL('./ci-local.mjs', import.meta.url), 'utf8')
  assert.match(m, /storeVol: 'ci-local-pnpm-store-runner'/)
  assert.doesNotMatch(m, /ci-local-pnpm-store'/)
})

test('fail closed without false reds: a step whose output lacks a final newline still gets its own end-marker line', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { spawnSync } = await import('node:child_process')
  const dir = mkdtempSync(path.join(tmpdir(), 'ci-local-'))
  const p = (x) => path.join(dir, x).split(path.sep).join('/')
  mkdirSync(p('w')); mkdirSync(p('steps'))
  // svelte-check ends its summary with an ANSI reset and no newline; that once glued the marker onto it.
  const sh = jobScript({ id: 't', matrix: {}, job: { steps: [{ name: 'colour', run: "printf 'found 0 errors\\033[39m'" }] } },
    { ...ctx, workspace: p('w'), temp: p('tmp'), stepsDir: p('steps') })
  for (const [f, body] of Object.entries(sh.steps)) writeFileSync(p(`steps/${f}`), body)
  writeFileSync(p('job.sh'), sh.main)
  const r = spawnSync('bash', [p('job.sh')], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(verifyMarkers(r.stdout, sh.markers), { ok: true, step: null }, r.stdout)
})

test('parseArgs rejects unknown flags, flags without a value, and a bad --parallel', async () => {
  const { parseArgs } = await import('./lib.mjs')
  assert.deepEqual(parseArgs(['--sha', 'abc', '--jobs', 'lint', '--parallel', '2']), { sha: 'abc', jobs: 'lint', parallel: '2' })
  assert.throws(() => parseArgs(['--help']), /unknown flag --help/)
  assert.throws(() => parseArgs(['--sha']), /--sha needs a value/)
  assert.throws(() => parseArgs(['--sha', '--jobs', 'lint']), /--sha needs a value/)
  assert.throws(() => parseArgs(['--parallel', '0']), /--parallel/)
  assert.throws(() => parseArgs(['--parallel', 'x']), /--parallel/)
  assert.throws(() => parseArgs(['--job-timeout-min', '-1']), /--job-timeout-min/)
})

test('job containers carry the run pid label so a killed run can be swept', async () => {
  const { RUN_LABEL } = await import('./lib.mjs')
  const a = jobRunArgs({ name: 'n', image: 'i', srcVol: 's', jobDir: '/j', cacheVol: null, storeVol: 'p', pid: 4242 })
  const i = a.indexOf('--label')
  assert.ok(i > 0, 'no --label')
  assert.equal(a[i + 1], `${RUN_LABEL}=4242`)
})

test('staleRuns picks only resources whose run pid is dead', async () => {
  const { staleRuns } = await import('./lib.mjs')
  const rows = [
    { name: 'c-dead', pid: '11' }, { name: 'c-live', pid: '22' }, { name: 'c-nolabel', pid: '' }, { name: 'c-junk', pid: 'x' },
  ]
  assert.deepEqual(staleRuns(rows, (p) => p === 22), ['c-dead'])
})

test('the image tag covers every file of the build context, not only the Dockerfile', async () => {
  const { imageTag } = await import('./image.mjs')
  const base = [['Dockerfile', 'FROM x\nCOPY dind-start.sh /usr/local/bin/ci-local-dind\n'], ['dind-start.sh', 'seq 1 60\n']]
  const t1 = imageTag(base, '10.0.0')
  assert.match(t1, /^gremion-ci-local:[0-9a-f]{12}$/)
  assert.notEqual(imageTag([base[0], ['dind-start.sh', 'seq 1 5\n']], '10.0.0'), t1, 'a dind-start.sh edit must change the tag')
  assert.notEqual(imageTag(base, '10.0.1'), t1, 'the pnpm version must change the tag')
  assert.equal(imageTag([...base].reverse(), '10.0.0'), t1, 'file order must not change the tag')
  assert.notEqual(imageTag([['Dockerfile', 'FROM x\nCOPY dind-start.sh /usr/local/bin/ci-local-dind\nseq 1 60\n'], ['dind-start.sh', '']], '10.0.0'), t1, 'moving bytes between files must change the tag')
})
