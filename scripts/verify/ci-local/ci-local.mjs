#!/usr/bin/env node
// ci-local: run the jobs the "Verify gate" check needs, from the commit's own ci.yml, in
// an ubuntu-latest stand-in container, so a branch is green locally before CI sees it.
//
//   node scripts/verify/ci-local/ci-local.mjs [--sha <sha>] [--base <sha>] [--jobs a,b]
//                                            [--parallel N] [--keep-images] [--job-timeout-min M]
//
// Prints progress on stderr and ONE JSON line on stdout:
//   {"pass":bool,"sha","base","jobs":[{"job","pass","ms","failedStep"}],"skipped":[{"job","why"}],"logs"}
// Exit 0 when every job passed, 1 when any failed, 2 when ci-local itself could not run.
//
// The commit is cloned once from the repository's git directory into a docker volume
// (a real checkout at the real sha, with history for the gitleaks range); each job copies
// it into its own workspace. Nothing in the Windows worktree (node_modules included) is
// touched. The jobs' docker legs use the host daemon through the socket, on the host
// network, so containers they start are reachable as in CI.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseWorkflow, gateJobs, expandJob, changesDecision, jobScript, verifyMarkers } from './lib.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const log = (m) => process.stderr.write(`[ci-local] ${m}\n`)

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts })
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed: ${(r.stderr || r.error || '').toString().trim().slice(-800)}`)
  return (r.stdout || '').trim()
}

function args(argv) {
  const o = {}
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) throw new Error(`unexpected argument ${argv[i]}`)
    const k = argv[i].slice(2)
    if (k === 'keep-images') { o[k] = true; continue }
    o[k] = argv[++i]
  }
  return o
}

function ensureImage(repo) {
  const pm = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).packageManager || ''
  const pnpm = (pm.match(/^pnpm@([0-9.]+)/) || [])[1]
  if (!pnpm) throw new Error('package.json has no pnpm packageManager')
  const dockerfile = fs.readFileSync(path.join(HERE, 'Dockerfile'), 'utf8')
  const tag = `gremion-ci-local:${createHash('sha256').update(dockerfile + pnpm).digest('hex').slice(0, 12)}`
  if (spawnSync('docker', ['image', 'inspect', tag], { stdio: 'ignore' }).status !== 0) {
    log(`building ${tag} (pnpm ${pnpm})`)
    sh('docker', ['build', '-q', '-t', tag, '--build-arg', `PNPM_VERSION=${pnpm}`, '-f', path.join(HERE, 'Dockerfile'), HERE])
  }
  return tag
}

function runJob(sub, { image, vol, sha, base, logsDir, timeoutMs }) {
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-local-job-'))
  const script = jobScript(sub, { sha, base, workspace: '/w', temp: '/tmp/runner', stepsDir: '/ci/steps' })
  fs.mkdirSync(path.join(jobDir, 'steps'))
  fs.writeFileSync(path.join(jobDir, 'job.sh'), script.main)
  for (const [f, b] of Object.entries(script.steps)) fs.writeFileSync(path.join(jobDir, 'steps', f), b)
  const safe = sub.id.replace(/[^a-z0-9-]/gi, '-').toLowerCase()
  const name = `ci-local-${sha.slice(0, 7)}-${safe}-${process.pid}`
  const logFile = path.join(logsDir, `${safe}.log`)
  const out = fs.openSync(logFile, 'w')
  const t0 = Date.now()
  return new Promise((resolve) => {
    const c = spawn('docker', [
      'run', '--rm', '--name', name, '--network', 'host',
      '-v', '/var/run/docker.sock:/var/run/docker.sock',
      '--mount', `type=volume,src=${vol},dst=/src,readonly`,
      '--mount', 'type=volume,src=ci-local-pnpm-store,dst=/pnpm-store',
      '--mount', `type=bind,src=${jobDir},dst=/ci,readonly`,
      '-e', 'npm_config_store_dir=/pnpm-store',
      image, 'bash', '-c', 'cp -a /src/w/. /w/ && bash /ci/job.sh',
    ], { stdio: ['ignore', out, out] })
    const timer = setTimeout(() => { log(`${sub.id}: timeout, stopping`); spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' }) }, timeoutMs)
    c.on('exit', (code) => {
      clearTimeout(timer)
      fs.closeSync(out)
      fs.rmSync(jobDir, { recursive: true, force: true })
      const text = fs.readFileSync(logFile, 'utf8')
      const failed = text.match(/::ci-local job-failed step=(\d+)/)
      const v = verifyMarkers(text, script.markers)
      const pass = code === 0 && v.ok
      const n = failed ? Number(failed[1]) : (!v.ok ? v.step : null)
      const step = n ? (sub.job.steps[n - 1] || {}) : null
      resolve({ job: sub.id, pass, ms: Date.now() - t0, failedStep: step ? (step.name || step.uses || `step ${n}`) + (failed ? '' : ' (no end marker: the step did not run to completion)') : (pass ? undefined : `container exit ${code}`), log: logFile })
    })
  })
}

async function pool(items, n, fn) {
  const out = []
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]) }
  }))
  return out
}

async function main() {
  const o = args(process.argv.slice(2))
  const repo = sh('git', ['rev-parse', '--show-toplevel'])
  const gitDir = sh('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const sha = sh('git', ['rev-parse', o.sha || 'HEAD'])
  const base = o.base ? sh('git', ['rev-parse', o.base]) : sh('git', ['merge-base', sha, 'origin/main'])
  const wf = parseWorkflow(sh('git', ['show', `${sha}:.github/workflows/ci.yml`]))
  const files = sh('git', ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', `${base}...${sha}`]).split('\n').filter(Boolean)
  const decision = changesDecision(wf, files)
  const wanted = o.jobs ? o.jobs.split(',') : gateJobs(wf)
  const skipped = []
  const jobs = wanted.filter((j) => {
    if (!wf.jobs[j]) throw new Error(`no job ${j} in ci.yml`)
    if (j === 'docker-build' && !decision.docker) { skipped.push({ job: j, why: 'no docker build input changed (changes filter)' }); return false }
    if (j === 'verify-census' && !decision.census) { skipped.push({ job: j, why: 'no census input changed (changes filter)' }); return false }
    return true
  })
  const subs = jobs.flatMap((j) => expandJob(j, wf.jobs[j]))
  const image = ensureImage(repo)
  const vol = `ci-local-src-${sha.slice(0, 12)}-${process.pid}`
  const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), `ci-local-${sha.slice(0, 7)}-`))
  sh('docker', ['volume', 'create', vol])
  let results = []
  try {
    log(`cloning ${sha.slice(0, 12)} into ${vol}`)
    sh('docker', ['run', '--rm', '--mount', `type=bind,src=${gitDir},dst=/repo-git,readonly`, '--mount', `type=volume,src=${vol},dst=/src`,
      image, 'bash', '-c', `git clone -q --no-checkout /repo-git /src/w && git -C /src/w checkout -q --detach ${sha}`])
    const timeoutMs = Number(o['job-timeout-min'] || 45) * 60000
    log(`running ${subs.length} job(s), ${o.parallel || 3} at a time; logs in ${logsDir}`)
    results = await pool(subs, Number(o.parallel || 3), async (sub) => {
      log(`start ${sub.id}`)
      const r = await runJob(sub, { image, vol, sha, base, logsDir, timeoutMs })
      log(`${r.pass ? 'ok  ' : 'FAIL'} ${sub.id} ${Math.round(r.ms / 1000)}s${r.pass ? '' : ' at ' + r.failedStep}`)
      return r
    })
  } finally {
    spawnSync('docker', ['volume', 'rm', '-f', vol], { stdio: 'ignore' })
    if (!o['keep-images']) {
      const imgs = spawnSync('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}', '--filter', 'reference=gremion-ci/*:ci'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
      if (imgs.length) spawnSync('docker', ['rmi', '-f', ...imgs], { stdio: 'ignore' })
    }
  }
  const pass = results.length > 0 && results.every((r) => r.pass)
  process.stdout.write(JSON.stringify({ pass, sha, base, jobs: results, skipped, logs: logsDir }) + '\n')
  process.exitCode = pass ? 0 : 1
}

main().catch((e) => {
  process.stdout.write(JSON.stringify({ pass: false, error: e.message }) + '\n')
  process.exitCode = 2
})
