#!/usr/bin/env node
// ci-local: run the jobs the "Verify gate" check needs, from the commit's own ci.yml, in
// an ubuntu-latest stand-in container, so a branch is green locally before CI sees it.
//
//   node scripts/verify/ci-local/ci-local.mjs [--sha <sha>] [--base <sha>] [--jobs a,b]
//                                            [--parallel N] [--job-timeout-min M]
//
// Prints progress on stderr and ONE JSON line on stdout:
//   {"pass":bool,"sha","base","jobs":[{"job","pass","ms","failedStep"}],"skipped":[{"job","why"}],"logs"}
// Exit 0 when every job passed, 1 when any failed, 2 when ci-local itself could not run.
//
// The commit is cloned once from the repository's git directory into a docker volume
// (a real checkout at the real sha, with history for the gitleaks range); each job copies
// it into its own workspace. Nothing in the Windows worktree (node_modules included) is
// touched. Each job runs its own Docker daemon inside its container (Docker-in-Docker,
// privileged), as a GitHub runner has its own: bind mounts of the workspace resolve, and
// containers the job starts are reachable on 127.0.0.1. The daemon's data root is a
// volume per pool slot (ci-local-dind-slot<N>), so base images stay cached between runs;
// `docker volume rm ci-local-dind-slot0 ...` frees that disk. Jobs run as `runner` (uid 1001) like
// ubuntu-latest; the pnpm store volume ci-local-pnpm-store-runner inherits the image's
// runner-owned /pnpm-store (the older ci-local-pnpm-store holds root-owned files; remove it).
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseWorkflow, gateJobs, expandJob, changesDecision, jobScript, verifyMarkers, jobRunArgs, cloneScript, cacheVolumeFor, parseArgs, staleRuns, RUN_LABEL } from './lib.mjs'
import { ensureImage } from './image.mjs'

const log = (m) => process.stderr.write(`[ci-local] ${m}\n`)

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts })
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed: ${(r.stderr || r.error || '').toString().trim().slice(-800)}`)
  return (r.stdout || '').trim()
}

function runJob(sub, { image, vol, sha, base, logsDir, timeoutMs, slot }) {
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
  const want = cacheVolumeFor(slot, new Set())
  const inUse = spawnSync('docker', ['ps', '-q', '--filter', `volume=${want}`], { encoding: 'utf8' }).stdout.trim()
  const cacheVol = cacheVolumeFor(slot, inUse ? new Set([want]) : new Set())
  if (!cacheVol) log(`${sub.id}: ${want} is in use by another run, using a throwaway data root`)
  return new Promise((resolve) => {
    const c = spawn('docker', jobRunArgs({ name, image, srcVol: vol, jobDir, cacheVol, storeVol: 'ci-local-pnpm-store-runner', pid: process.pid }), { stdio: ['ignore', out, out] })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; log(`${sub.id}: timeout, stopping`); spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' }) }, timeoutMs)
    let done = false
    c.on('error', (e) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { fs.closeSync(out) } catch {}
      fs.rmSync(jobDir, { recursive: true, force: true })
      resolve({ job: sub.id, pass: false, ms: Date.now() - t0, failedStep: `spawn failed: ${e.message}`, log: logFile })
    })
    c.on('exit', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      fs.closeSync(out)
      fs.rmSync(jobDir, { recursive: true, force: true })
      const text = fs.readFileSync(logFile, 'utf8')
      const failed = text.match(/::ci-local job-failed step=(\d+)/)
      const v = verifyMarkers(text, script.markers)
      const pass = code === 0 && v.ok && !timedOut
      const n = failed ? Number(failed[1]) : (!v.ok ? v.step : null)
      const step = n ? (sub.job.steps[n - 1] || {}) : null
      const timeout = timedOut ? `timed out after ${Math.round(timeoutMs / 60000)} min${step ? `, in or before: ${step.name || step.uses || `step ${n}`}` : ''}` : null
      resolve({ job: sub.id, pass, ms: Date.now() - t0, timedOut: timedOut || undefined, failedStep: timeout ? timeout : step ? (step.name || step.uses || `step ${n}`) + (failed ? '' : ' (no end marker: the step did not run to completion)') : (pass ? undefined : `container exit ${code}`), log: logFile })
    })
  })
}

function labelled(kind, filterPid) {
  const fmt = kind === 'container' ? '{{.Names}}\t{{.Label "' + RUN_LABEL + '"}}' : '{{.Name}}\t{{.Label "' + RUN_LABEL + '"}}'
  const args = kind === 'container' ? ['ps', '-a'] : ['volume', 'ls']
  const f = filterPid ? `label=${RUN_LABEL}=${filterPid}` : `label=${RUN_LABEL}`
  const r = spawnSync('docker', [...args, '--filter', f, '--format', fmt], { encoding: 'utf8' })
  if (r.status !== 0) { log(`could not list ${kind}s for cleanup: ${(r.stderr || '').trim().slice(-300)}`); return [] }
  return r.stdout.split('\n').filter(Boolean).map((l) => { const [name, pid] = l.split('\t'); return { name, pid } })
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

function removeRun(pid) {
  const cs = labelled('container', pid).map((r) => r.name)
  if (cs.length) spawnSync('docker', ['rm', '-f', ...cs], { stdio: 'ignore' })
  const vs = labelled('volume', pid).map((r) => r.name)
  if (vs.length) spawnSync('docker', ['volume', 'rm', '-f', ...vs], { stdio: 'ignore' })
}

// A killed earlier run (TaskStop, a closed terminal) never reached its finally block.
function sweepStale() {
  const cs = staleRuns(labelled('container'), isAlive)
  const vs = staleRuns(labelled('volume'), isAlive)
  if (cs.length) { log(`removing ${cs.length} container(s) left by a killed run: ${cs.join(' ')}`); spawnSync('docker', ['rm', '-f', ...cs], { stdio: 'ignore' }) }
  if (vs.length) { log(`removing ${vs.length} volume(s) left by a killed run: ${vs.join(' ')}`); spawnSync('docker', ['volume', 'rm', '-f', ...vs], { stdio: 'ignore' }) }
}

async function pool(items, n, fn) {
  const out = []
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async (_, slot) => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], slot) }
  }))
  return out
}

async function main() {
  const o = parseArgs(process.argv.slice(2))
  sweepStale()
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
  const image = ensureImage(repo, { log })
  const vol = `ci-local-src-${sha.slice(0, 12)}-${process.pid}`
  const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), `ci-local-${sha.slice(0, 7)}-`))
  sh('docker', ['volume', 'create', '--label', `${RUN_LABEL}=${process.pid}`, vol])
  const onSignal = (sig) => {
    log(`${sig}: removing this run's containers and source volume`)
    removeRun(process.pid)
    process.exit(sig === 'SIGTERM' ? 143 : 130) // 128 + the signal number
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  let results = []
  try {
    log(`cloning ${sha.slice(0, 12)} into ${vol}`)
    const originMain = spawnSync('git', ['rev-parse', '--verify', '-q', 'origin/main'], { encoding: 'utf8' }).stdout.trim() || base
    sh('docker', ['run', '--rm', '--mount', `type=bind,src=${gitDir},dst=/repo-git,readonly`, '--mount', `type=volume,src=${vol},dst=/src`,
      image, 'bash', '-c', cloneScript({ sha, originMain })])
    const timeoutMs = Number(o['job-timeout-min'] || 45) * 60000
    log(`running ${subs.length} job(s), ${o.parallel || 3} at a time; logs in ${logsDir}`)
    results = await pool(subs, Number(o.parallel || 3), async (sub, slot) => {
      log(`start ${sub.id} (slot ${slot})`)
      const r = await runJob(sub, { image, vol, sha, base, logsDir, timeoutMs, slot })
      log(`${r.pass ? 'ok  ' : 'FAIL'} ${sub.id} ${Math.round(r.ms / 1000)}s${r.pass ? '' : ' at ' + r.failedStep}`)
      return r
    })
  } finally {
    spawnSync('docker', ['volume', 'rm', '-f', vol], { stdio: 'ignore' })
  }
  const pass = results.length > 0 && results.every((r) => r.pass)
  process.stdout.write(JSON.stringify({ pass, sha, base, jobs: results, skipped, logs: logsDir }) + '\n')
  process.exitCode = pass ? 0 : 1
}

main().catch((e) => {
  process.stdout.write(JSON.stringify({ pass: false, error: e.message }) + '\n')
  process.exitCode = 2
})
