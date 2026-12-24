// The reader-login block of gremion-ui/scripts/fresh-init-proof.sh searches the
// server log for SQLSTATE 28P01. Its verdict has to follow from what the log
// says and from how `docker logs` exited -- not from how much the writer still
// had to say when the search found its match. The block is cut out of the real
// script and run against a stub `docker`: no container, no database, no network.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { judgeFreshInit } from './suites/integration.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = readFileSync(path.join(HERE, '../../gremion-ui/scripts/fresh-init-proof.sh'), 'utf8').replace(/\r\n/g, '\n')
const BLOCK_START = '# -- a REAL login as the public reader'
const BLOCK_END = '# -- module-OFF:'

const LAST_LOG_LINE = 'LOG:  last-server-log-line-sentinel'
const LOGS_ERROR = 'Error response from daemon: stub-logs-failure-sentinel'
const REFUSED_LINE = 'FATAL:  28P01: password authentication failed for user "gremion_public_reader"'
// Far beyond any pipe buffer, so the writer is still writing when a reader that
// stops at the first match has gone.
const FILLER = 'LOG:  00000: further server output\n'.repeat(20000)

function loginBlock() {
  const start = SCRIPT.indexOf(`\n${BLOCK_START}`)
  const end = SCRIPT.indexOf(`\n${BLOCK_END}`)
  assert.ok(start >= 0 && end > start, 'the login block was not found in fresh-init-proof.sh')
  const block = SCRIPT.slice(start + 1, end)
  for (const needle of ['reader_probe', 'docker logs', '28P01']) {
    assert.ok(block.includes(needle), `the block taken from fresh-init-proof.sh lacks "${needle}"`)
  }
  return block
}

// `docker logs` replays a postgres server log on stderr, and so does the stub.
// `exec cat` makes the stub itself die of a closed pipe, as the client would.
const STUB = `#!/usr/bin/env bash
here="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
printf '%s\\n' "$1" >> "$here/calls"
case "$1" in
  exec)
    case "$*" in
      *PGPASSWORD=proof_WRONG*)
        echo 'psql: error: FATAL:  password authentication failed for user "gremion_public_reader"' >&2
        exit 2 ;;
      *) echo 1; exit 0 ;;
    esac ;;
  logs)
    if [ -f "$here/logs-fail" ]; then
      cat "$here/server.log" >&2
      echo '${LOGS_ERROR}' >&2
      exit 1
    fi
    exec cat "$here/server.log" >&2 ;;
  *) echo "stub docker: unexpected command $*" >&2; exit 99 ;;
esac
`

function harness(block) {
  const strict = SCRIPT.match(/^set -euo pipefail$/m)
  assert.ok(strict, 'fresh-init-proof.sh no longer runs under set -euo pipefail')
  const say = SCRIPT.match(/^say\(\) \{.*\}$/m)
  assert.ok(say, 'say() was not found in fresh-init-proof.sh')
  return [
    'here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'export PATH="$here:$PATH"',
    // Never reach a real docker.
    '[ "$(command -v docker)" = "$here/docker" ] || { echo "harness: the stub docker is not first on PATH" >&2; exit 97; }',
    strict[0],
    'NAME=fresh-init-stub',
    'fail=0',
    say[0],
    block,
    'echo "harness: fail=$fail"',
    '',
  ].join('\n')
}

function runLogin({ serverLog, logsFail = false }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'fresh-init-log-'))
  try {
    writeFileSync(path.join(dir, 'docker'), STUB)
    chmodSync(path.join(dir, 'docker'), 0o755)
    writeFileSync(path.join(dir, 'server.log'), serverLog)
    if (logsFail) writeFileSync(path.join(dir, 'logs-fail'), '')
    writeFileSync(path.join(dir, 'harness.sh'), harness(loginBlock()))
    const res = spawnSync('bash', ['harness.sh'], { cwd: dir, encoding: 'utf8', timeout: 60_000, maxBuffer: 32 * 1024 * 1024 })
    assert.equal(res.status, 0, `the harness did not run to its end: status ${res.status} ${res.error ?? ''}\n${res.stderr.slice(-2000)}`)
    const calls = existsSync(path.join(dir, 'calls')) ? readFileSync(path.join(dir, 'calls'), 'utf8') : ''
    assert.match(calls, /^logs$/m, 'the block never asked the stub for the server log')
    return {
      stdout: res.stdout,
      fail: res.stdout.match(/^harness: fail=(\d+)$/m)?.[1],
      failLines: res.stdout.split('\n').filter((l) => l.startsWith('FAIL ')),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// What a reader of the CI record sees: the script exits 1, and the warnings on
// stderr are long enough to push everything else out of the tail.
function judgedDetail(run) {
  return judgeFreshInit({ code: 1, stdout: run.stdout, stderr: 'warning: unrelated noise\n'.repeat(100) }).detail
}

const WITH_28P01 = `${REFUSED_LINE}\n${FILLER}${LAST_LOG_LINE}\n`
const WITHOUT_28P01 = `LOG:  database system is ready\n${FILLER}${LAST_LOG_LINE}\n`

test('fresh-init login block: a 28P01 line followed by a long log passes', () => {
  const run = runLogin({ serverLog: WITH_28P01 })
  assert.deepEqual(run.failLines, [])
  assert.equal(run.fail, '0')
  assert.match(run.stdout, /ok reader login: a wrong password is refused \(28P01\)/)
})

test('fresh-init login block: a log without 28P01 fails and the judge keeps the end of the server log', () => {
  const run = runLogin({ serverLog: WITHOUT_28P01 })
  assert.equal(run.fail, '1')
  assert.match(run.failLines.join('\n'), /28P01/)
  assert.doesNotMatch(run.stdout, /ok reader login: a wrong password/)
  assert.ok(judgedDetail(run).includes(LAST_LOG_LINE), `the last server log line is not in the judged detail:\n${judgedDetail(run)}`)
})

test('fresh-init login block: a failing docker logs fails and says so, although 28P01 was written', () => {
  const run = runLogin({ serverLog: WITH_28P01, logsFail: true })
  assert.equal(run.fail, '1')
  const fails = run.failLines.join('\n')
  assert.match(fails, /docker logs/, `the FAIL line does not name the failing command:\n${fails}`)
  assert.doesNotMatch(fails, /no SQLSTATE 28P01/, 'a failing docker logs must not read as a missing 28P01 line')
  assert.doesNotMatch(run.stdout, /ok reader login: a wrong password/)
  assert.ok(judgedDetail(run).includes(LOGS_ERROR), `the docker error is not in the judged detail:\n${judgedDetail(run)}`)
})
