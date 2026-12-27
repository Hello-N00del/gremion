// The request helper of test/host/integration/audit-delivery-proof.sh, run the way the proof runs it: the script on
// stdin, the request in the arguments.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import http from 'node:http'

const script = readFileSync(new URL('./request.mjs', import.meta.url), 'utf8')

function run(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-', ...args], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    let out = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, lines: out.split('\n') }))
    child.stdin.end(script)
  })
}

async function withServer(handler, use) {
  const server = http.createServer(handler)
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  try {
    return await use(`http://127.0.0.1:${server.address().port}`)
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

test('sends method, headers, body and a secret taken from the environment; prints status, time and body', async () => {
  let seen
  await withServer(
    (req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        seen = { method: req.method, url: req.url, headers: req.headers, body }
        res.writeHead(201, { 'content-type': 'application/json' })
        res.end('{"id":"one",\n"ok":true}')
      })
    },
    async (base) => {
      const answer = await run(
        ['PATCH', `${base}/a/b`, 'H:host=rat.proof.test', 'H:x-tenant-slug=proof-x', 'S:x-internal-auth=THE_SECRET', 'B:{"title":"a=b"}'],
        { THE_SECRET: 'value-from-the-environment' },
      )
      assert.equal(answer.code, 0)
      assert.match(answer.lines[0], /^201 [0-9]+$/)
      assert.equal(answer.lines[1], '{"id":"one", "ok":true}')
    },
  )
  assert.equal(seen.method, 'PATCH')
  assert.equal(seen.url, '/a/b')
  assert.equal(seen.headers.host, 'rat.proof.test')
  assert.equal(seen.headers['x-tenant-slug'], 'proof-x')
  assert.equal(seen.headers['x-internal-auth'], 'value-from-the-environment')
  assert.equal(seen.headers['content-type'], 'application/json')
  assert.equal(seen.body, '{"title":"a=b"}')
})

test('a secret that the environment does not hold ends the call before anything is sent', async () => {
  let calls = 0
  await withServer(
    (_req, res) => {
      calls += 1
      res.end()
    },
    async (base) => {
      const answer = await run(['GET', base, 'S:x-internal-auth=NOT_SET_ANYWHERE'])
      assert.equal(answer.code, 0)
      assert.match(answer.lines[0], /^000 [0-9]+$/)
      assert.equal(answer.lines[1], 'no NOT_SET_ANYWHERE in the environment')
    },
  )
  assert.equal(calls, 0)
})

test('no answer is 000, never a status', async () => {
  let base
  await withServer(
    (_req, res) => res.end(),
    async (url) => {
      base = url
    },
  )
  const answer = await run(['GET', base])
  assert.equal(answer.code, 0)
  assert.match(answer.lines[0], /^000 [0-9]+$/)
})
