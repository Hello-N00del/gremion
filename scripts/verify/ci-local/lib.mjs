// ci-local, pure part: read the commit's own ci.yml and turn each job the "Verify gate"
// needs into a bash script with GitHub's step semantics. Nothing here touches Docker.
//
// Fail loudly, never silently: an action, expression, shell or `if` this mirror does not
// understand throws, so a CI change the mirror cannot follow shows up as a failing run
// (and as a failing parity test), never as a shorter run that still reads green.
import YAML from 'yaml'

export function parseWorkflow(text) {
  return YAML.parse(text)
}

// The jobs the required check waits on. `changes` is a filter, not a leg: ci-local
// evaluates it itself (changesDecision) instead of running it.
export function gateJobs(wf) {
  const needs = wf.jobs?.['verify-gate']?.needs
  if (!Array.isArray(needs) || !needs.length) throw new Error('ci.yml: verify-gate has no needs list')
  return needs.filter((j) => j !== 'changes')
}

export function expandJob(name, job) {
  const inc = job.strategy?.matrix?.include
  if (job.strategy?.matrix && !Array.isArray(inc)) throw new Error(`${name}: only matrix.include is supported`)
  if (!inc) return [{ id: name, name, job, matrix: {} }]
  return inc.map((m) => ({ id: `${name}[${m.name}]`, name, job, matrix: m }))
}

const EXPR = /\$\{\{\s*([^}]+?)\s*\}\}/g
function resolve(expr, c) {
  const m = expr.match(/^matrix\.([A-Za-z0-9_-]+)$/)
  if (m) { if (c.matrix && m[1] in c.matrix) return String(c.matrix[m[1]]); return undefined }
  const env = expr.match(/^env\.([A-Za-z0-9_]+)$/)
  if (env) return c.env && env[1] in c.env ? String(c.env[env[1]]) : undefined
  return {
    'github.sha': c.sha,
    'github.event.pull_request.head.sha': c.sha,
    'github.event.pull_request.base.sha': c.base,
    'github.workspace': c.workspace,
    'runner.temp': c.temp,
    'runner.os': 'Linux',
    'github.event_name': 'pull_request',
  }[expr]
}

export function substitute(text, c) {
  return String(text).replace(EXPR, (all, expr) => {
    const v = resolve(expr.trim(), c)
    if (v === undefined) throw new Error(`unsupported expression ${all}`)
    return v
  })
}

// GitHub on Linux: unspecified shell = `bash -e {0}`; `shell: bash` = `bash --noprofile --norc -eo pipefail {0}`.
export function shellFor(shell) {
  if (shell === undefined) return ['bash', '-e']
  if (shell === 'bash') return ['bash', '--noprofile', '--norc', '-eo', 'pipefail']
  throw new Error(`unsupported shell ${shell}`)
}

// How each action is mirrored. checkout/setup-* are provided by the image and the
// pre-checked-out workspace; artifact uploads have no local meaning; gitleaks runs
// the same scanner over the PR's commit range.
export const USES_MAP = {
  'actions/checkout': { action: 'checkout', why: 'workspace is a checkout of the commit' },
  'pnpm/action-setup': { action: 'provided', why: 'pnpm is installed standalone in the image at packageManager' },
  'actions/setup-node': { action: 'provided', why: 'node 26 is in the image; pnpm store volume stands in for the cache' },
  'actions/upload-artifact': { action: 'skip', why: 'artifact upload has no local meaning' },
  'gitleaks/gitleaks-action': { action: 'run', run: 'gitleaks git --redact --verbose --log-opts="${CI_LOCAL_BASE}..${CI_LOCAL_SHA}" .', why: 'same scanner over the PR range', keepEnv: ['GITLEAKS_CONFIG'] }, // GITHUB_TOKEN/GITLEAKS_LICENSE are the action's GitHub auth; the CLI needs neither
}

export function stepPlan(step, c) {
  if (step.uses) {
    const m = USES_MAP[step.uses.split('@')[0]]
    if (!m) throw new Error(`unmapped action ${step.uses}`)
    if (m.action !== 'run') return { action: m.action, why: m.why }
    const env = Object.fromEntries(Object.entries(step.env || {}).filter(([k]) => (m.keepEnv || []).includes(k)))
    return { action: 'run', run: m.run, shell: shellFor('bash'), env, cond: parseIf(step.if) }
  }
  return { action: 'run', run: substitute(step.run, c), shell: shellFor(step.shell), env: step.env || {}, wd: step['working-directory'], id: step.id, cond: parseIf(step.if) }
}

// Step `if`: a conjunction of the atoms GitHub workflows here actually use. Anything else
// throws. afterFailure: the step still runs once an earlier step failed (always()/!cancelled());
// needsRan: step ids that must have run (steps.<id>.outcome != 'skipped').
export function parseIf(raw) {
  if (raw === undefined) return { afterFailure: false, needsRan: [] }
  let s = String(raw).trim()
  const m = s.match(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/)
  if (m) s = m[1]
  const out = { afterFailure: false, needsRan: [] }
  for (const atom of s.split('&&').map((a) => a.trim())) {
    if (atom === 'always()' || atom === '!cancelled()') out.afterFailure = true
    else if (atom === 'success()' || atom === "github.event_name == 'pull_request'") { /* true locally */ }
    else {
      const r = atom.match(/^steps\.([A-Za-z0-9_-]+)\.outcome != 'skipped'$/)
      if (!r) throw new Error(`unsupported if: ${raw}`)
      out.needsRan.push(r[1])
    }
  }
  return out
}

export function changesPatterns(wf) {
  const run = (wf.jobs?.changes?.steps || []).map((s) => s.run || '').join('\n')
  const d = run.match(/^\s*pattern='([^']+)'/m)
  const c = run.match(/^\s*census_pattern='([^']+)'/m)
  if (!d || !c) throw new Error('ci.yml: changes filter patterns not found')
  return { docker: new RegExp(d[1]), census: new RegExp(c[1]) }
}

export function changesDecision(wf, files) {
  const p = changesPatterns(wf)
  return { docker: files.some((f) => p.docker.test(f)), census: files.some((f) => p.census.test(f)) }
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`

// One master script per (sub)job plus one file per run step. Markers on stdout let the
// host attribute a failure to its step. GitHub semantics: after the first failing step,
// later steps are skipped unless their `if` allows running after a failure; the job
// fails at the end with the first failing step recorded.
export function jobScript(sub, c) {
  const job = sub.job
  const cc = { ...c, matrix: sub.matrix }
  const envOf = (o) => Object.entries(o || {}).map(([k, v]) => `export ${k}=${q(substitute(v, cc))}`)
  const defaultWd = job.defaults?.run?.['working-directory']
  const varOf = (id) => `ran_${id.replace(/[^A-Za-z0-9_]/g, '_')}`
  const steps = {}
  const markers = []
  const lines = [
    'set -u',
    'failed=0',
    `export CI=true GITHUB_ACTIONS=true RUNNER_OS=Linux GITHUB_EVENT_NAME=pull_request GITHUB_SHA=${c.sha} CI_LOCAL_SHA=${c.sha} CI_LOCAL_BASE=${c.base}`,
    `export GITHUB_WORKSPACE=${c.workspace} RUNNER_TEMP=${c.temp} GITHUB_OUTPUT=${c.temp}/gh_output GITHUB_ENV=${c.temp}/gh_env GITHUB_PATH=${c.temp}/gh_path GITHUB_STEP_SUMMARY=${c.temp}/gh_summary`,
    'mkdir -p "$RUNNER_TEMP" && touch "$GITHUB_OUTPUT" "$GITHUB_ENV" "$GITHUB_PATH" "$GITHUB_STEP_SUMMARY"',
    ...envOf(job.env),
  ]
  ;(job.steps || []).forEach((s, i) => {
    const n = i + 1
    // Labels are printed as single-quoted literals: a name like 'Build ${{ matrix.name }}'
    // must never be parsed by bash (it once aborted the step and still read as job-ok).
    const label = (s.name || s.uses || 'step').replace(/[\r\n]+/g, ' ')
    const say = (text) => `printf '%s\\n' ${q(text)}`
    const p = stepPlan(s, cc)
    markers.push({ n, run: p.action === 'run' })
    if (p.action !== 'run') { lines.push(say(`::ci-local skip ${n} ${p.action}: ${label}`)); return }
    steps[`${n}.sh`] = p.run + '\n'
    const wd = p.wd || defaultWd
    const dir = wd ? `${c.workspace}/${substitute(wd, cc)}` : c.workspace
    const gate = [p.cond.afterFailure ? 'true' : '[ "$failed" = 0 ]', ...p.cond.needsRan.map((id) => `[ "\${${varOf(id)}:-0}" = 1 ]`)].join(' && ')
    lines.push(
      `if ${gate}; then`,
      `  ${say(`::ci-local step ${n} ${label}`)}`,
      '  (',
      `    cd "${dir}" || exit 1`,
      '    if grep -q "<<" "$GITHUB_ENV"; then echo "ci-local: multiline GITHUB_ENV is not supported" >&2; exit 97; fi',
      '    set -a; . "$GITHUB_ENV"; set +a',
      '    if [ -s "$GITHUB_PATH" ]; then export PATH="$(tac "$GITHUB_PATH" | paste -sd: -):$PATH"; fi',
      ...envOf(p.env).map((l) => '    ' + l),
      `    exec ${p.shell.join(' ')} ${c.stepsDir || '/ci/steps'}/${n}.sh`,
      '  )',
      '  rc=$?',
      ...(p.id ? [`  ${varOf(p.id)}=1`] : []),
      // Leading newline: a step whose output lacks a final one (svelte-check ends on an ANSI
      // reset) must not glue the marker onto its last line, or the host reads a false red.
      `  printf '\\n::ci-local end %s rc=%s\\n' ${n} "$rc"`,
      `  if [ $rc -ne 0 ] && [ "$failed" = 0 ]; then failed=${n}; fi`,
      'else',
      `  ${say(`::ci-local skip ${n} after-failure: ${label}`)}`,
      'fi',
    )
  })
  lines.push('if [ "$failed" != 0 ]; then printf \'\\n::ci-local job-failed step=%s\\n\' "$failed"; exit 1; fi', "printf '\\n::ci-local job-ok\\n'")
  return { main: lines.join('\n') + '\n', steps, markers }
}

// Host-side, fail closed: a job passes only when every run step printed its own
// `end <n> rc=0`. job-ok alone proves nothing (a script error can skip a step and fall through).
export function verifyMarkers(text, markers) {
  for (const m of markers) {
    if (!m.run) continue
    if (!new RegExp(`^::ci-local end ${m.n} rc=0$`, 'm').test(text)) return { ok: false, step: m.n }
  }
  return { ok: /^::ci-local job-ok$/m.test(text), step: null }
}

// The host's verdict on one finished job container. A timeout is never a pass, even when the
// job printed job-ok before its container was removed, and it is named as a timeout.
export function jobVerdict({ code, text, markers, steps = [], timedOut = false, timeoutMs = 0 }) {
  const v = verifyMarkers(text, markers)
  const failed = text.match(/::ci-local job-failed step=(\d+)/)
  const n = failed ? Number(failed[1]) : (v.ok ? null : v.step)
  const step = n ? (steps[n - 1]?.name || steps[n - 1]?.uses || `step ${n}`) : null
  if (timedOut) return { pass: false, timedOut: true, failedStep: `timed out after ${Math.round(timeoutMs / 60000)} min${step ? `, at: ${step}` : ''}` }
  if (code === 0 && v.ok) return { pass: true }
  if (!step) return { pass: false, failedStep: `container exit ${code}` }
  return { pass: false, failedStep: step + (failed ? '' : ' (no end marker: the step did not run to completion)') }
}

// 128 + the signal number, as a shell reports it.
export const signalExitCode = (sig) => (sig === 'SIGTERM' ? 143 : 130)

// One Docker daemon per job, inside the job container (Docker-in-Docker), as a GitHub
// runner has its own daemon: paths a test bind-mounts exist for that daemon, and ports
// its containers publish are reachable on 127.0.0.1 from the job. The data root is a
// volume per pool slot, so base images stay warm across runs while disk stays bounded
// by the slot count; null means a throwaway volume (another run holds the slot).
export function cacheVolumeFor(slot, busy) {
  const v = `ci-local-dind-slot${slot}`
  return busy.has(v) ? null : v
}

export function jobRunArgs({ name, image, srcVol, jobDir, cacheVol, storeVol, pid }) {
  const data = cacheVol ? `type=volume,src=${cacheVol},dst=/var/lib/docker` : 'type=volume,dst=/var/lib/docker'
  // The job's own images are removed afterwards so a slot holds base layers, not builds.
  // The container starts as root (dind and the cleanup need it); only the workspace copy and the
  // job drop to runner (uid 1001), as on ubuntu-latest. setpriv keeps the environment (su/sudo -u
  // would reset PATH and npm_config_store_dir); HOME/USER/LOGNAME are set to runner's explicitly.
  // rc starts at 1 so a dind that fails to start still exits non-zero.
  const asRunner = 'setpriv --reuid=1001 --regid=1001 --init-groups env HOME=/home/runner USER=runner LOGNAME=runner '
    + "bash -c 'cp -a --no-preserve=ownership /src/w/. /w/ && bash /ci/job.sh'"
  const cmd = `rc=1; ci-local-dind && { ${asRunner}; rc=$?; }; `
    + "docker ps -aq | xargs -r docker rm -f >/dev/null 2>&1; "
    + "docker images -q --filter 'reference=gremion-ci/*' | xargs -r docker rmi -f >/dev/null 2>&1; "
    + 'docker volume prune -af >/dev/null 2>&1; exit "$rc"'
  return [
    'run', '--rm', '--name', name, '--privileged', '--label', `${RUN_LABEL}=${pid}`,
    '--mount', data,
    '--mount', `type=volume,src=${srcVol},dst=/src,readonly`,
    '--mount', `type=volume,src=${storeVol},dst=/pnpm-store`,
    '--mount', `type=bind,src=${jobDir},dst=/ci,readonly`,
    '-e', 'npm_config_store_dir=/pnpm-store',
    image, 'bash', '-c', cmd,
  ]
}

const SHA_RE = /^[0-9a-f]{40}$/
// Like actions/checkout with fetch-depth 0: full history, the commit checked out
// detached, and origin/main present (contracts-check resolves its base from it).
export function cloneScript({ sha, originMain }) {
  if (!SHA_RE.test(sha) || !SHA_RE.test(originMain)) throw new Error('cloneScript: sha and originMain must be full hex shas')
  return `git clone -q --no-checkout /repo-git /src/w && git -C /src/w update-ref refs/remotes/origin/main ${originMain} && git -C /src/w checkout -q --detach ${sha}`
}

// Every container and volume a run creates carries its pid, so the next run can remove what a
// killed run left behind (a kill on Windows skips the process's own cleanup).
export const RUN_LABEL = 'ci-local.pid'

const FLAGS = { sha: 'str', base: 'str', jobs: 'str', parallel: 'posint', 'job-timeout-min': 'posint' }
export function parseArgs(argv) {
  const o = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`)
    const k = a.slice(2)
    if (!(k in FLAGS)) throw new Error(`unknown flag --${k} (known: ${Object.keys(FLAGS).map((f) => '--' + f).join(' ')})`)
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new Error(`--${k} needs a value`)
    if (FLAGS[k] === 'posint' && !/^[1-9][0-9]*$/.test(v)) throw new Error(`--${k} must be a positive integer, got ${v}`)
    o[k] = v
    i++
  }
  return o
}

// rows: [{name, pid}] from docker ps/volume ls with the RUN_LABEL value; isAlive(pidNumber) -> bool.
export function staleRuns(rows, isAlive) {
  return rows.filter((r) => /^[0-9]+$/.test(r.pid || '') && !isAlive(Number(r.pid))).map((r) => r.name)
}
