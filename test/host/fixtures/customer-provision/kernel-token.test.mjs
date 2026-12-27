// node --test test/host/fixtures/customer-provision/kernel-token.test.mjs
//
// The two helpers of the proof phase customer-kernel-token against stubs on the loopback address.
// kernel-token.mjs: a code flow of gremion-ui's client at the customer's own realm (PKCE, the client secret
// from a file, the level asked by acr_values), and the app's own route as a signed-in person.
// kernel-call.mjs: one request to the kernel API as the app container sends it, run the way the phase runs it.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const TOKEN_SCRIPT = join(HERE, 'kernel-token.mjs')
const CALL_SCRIPT = join(HERE, 'kernel-call.mjs')
const HOST = 'rat.proof-x.test'
const SLUG = 'proof-x'
const REALM = `https://${HOST}/auth/realms/${SLUG}`
const USER = 'roles+proof-x-rat@proof.test'
// made up for each run
const TYPED = `Stub-Aa1!-${randomUUID()}`
const CLIENT_SECRET = `stub-${randomUUID()}`
const TOTP_SECRET = 'AAAABBBBCCCCDDDD'
// the value a later enrolment page offers, and the one an unfinished enrolment left on file
const NEXT_TOTP = 'EEEEFFFFEEEEFFFF'
const LEFT_TOTP = 'ZZZZZZZZZZZZZZZZ'

const seen = { authorize: [], tokenPosts: [], invite: null, enrolled: 0, otp: 0 }
const codes = new Map()

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwtOf = (claims) => `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(claims)}.${'S'.repeat(40)}`

function body(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}
const page = (res, html) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(html)
}
const redirect = (res, location, headers = {}) => {
  res.writeHead(302, { location, ...headers })
  res.end()
}
const json = (res, status, o) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(o))
}

/** gremion-ui and Keycloak on ONE host, as the realm router serves them. */
async function stub(req, res) {
  const u = new URL(req.url, `https://${HOST}`)
  if (req.headers.host !== HOST) return redirect(res, 'https://wrong-host.invalid/')
  const kc = `/auth/realms/${SLUG}`
  const q = u.searchParams
  const form = (step) => `${kc}/login-actions/${step}?sid=${q.get('sid')}`
  if (u.pathname === `${kc}/protocol/openid-connect/auth`) {
    const sid = String(seen.authorize.length + 1)
    seen.authorize.push(Object.fromEntries(q))
    return page(res, `<form action="${kc}/login-actions/password?sid=${sid}" method="post"><input name="username"><input name="password" type="password"></form>`)
  }
  const flow = seen.authorize[Number(q.get('sid')) - 1]
  const done = () => {
    const code = `code-${q.get('sid')}`
    codes.set(code, flow)
    return redirect(res, `${flow.redirect_uri}?code=${code}&state=${seen.otherState ?? flow.state ?? ''}`)
  }
  if (u.pathname === `${kc}/login-actions/password`) {
    const f = new URLSearchParams(await body(req))
    if (f.get('username') !== USER || f.get('password') !== TYPED) return page(res, 'refused')
    if (flow.acr_values === 'loa2') return page(res, `<form action="${form('otp')}" method="post"><input name="otp"></form>`)
    // the first sign-in of an account without a second factor: the required action
    if (seen.wantEnrol) return page(res, `<form action="${form('totp')}" method="post"><input name="totpSecret" value="${seen.enrolValue ?? TOTP_SECRET}"><input name="totp"></form>`)
    return done()
  }
  if (u.pathname === `${kc}/login-actions/totp`) {
    seen.enrolled += 1
    seen.wantEnrol = false
    return done()
  }
  if (u.pathname === `${kc}/login-actions/otp`) {
    seen.otp += 1
    return done()
  }
  if (u.pathname === `${kc}/protocol/openid-connect/token`) {
    const f = new URLSearchParams(await body(req))
    seen.tokenPosts.push(Object.fromEntries(f))
    const from = codes.get(f.get('code'))
    const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url')
    if (!from || f.get('client_secret') !== CLIENT_SECRET || challenge !== from.code_challenge || f.get('redirect_uri') !== from.redirect_uri) {
      return json(res, 401, { error: 'unauthorized_client' })
    }
    const acr = from.acr_values === 'loa2' ? 'loa2' : 'loa1'
    const claims = { iss: REALM, azp: 'gremion-ui', aud: ['gremion-ui', 'gremion-kernel-api'], sub: 'u-1', acr, auth_time: 1000, iat: 1000, exp: 1300 }
    return json(res, 200, { access_token: jwtOf(claims), token_type: 'Bearer' })
  }
  // ── gremion-ui ───────────────────────────────────────────────────────────
  if (u.pathname === '/auth/csrf') return json(res, 404, {})
  if (u.pathname === '/auth/signin/keycloak' && req.method === 'POST') {
    const a = new URL(`${REALM}/protocol/openid-connect/auth`)
    a.searchParams.set('redirect_uri', `https://${HOST}/auth/callback/keycloak`)
    a.searchParams.set('state', 'app-state')
    for (const k of ['acr_values', 'max_age']) if (q.has(k)) a.searchParams.set(k, q.get(k))
    return redirect(res, a.toString())
  }
  if (u.pathname === '/auth/callback/keycloak') return redirect(res, '/', { 'set-cookie': '__Secure-authjs.session-token=stub-session; Path=/; Secure; HttpOnly' })
  if (u.pathname === '/api/members/invite' && req.method === 'POST') {
    seen.invite = { origin: req.headers.origin, cookie: req.headers.cookie, body: JSON.parse(await body(req)) }
    if (req.headers.origin !== `https://${HOST}` || !String(req.headers.cookie).includes('session-token=stub-session')) return json(res, 403, { success: false, code: 'forbidden' })
    return json(res, 201, { success: true, data: { result: 'created', inviteId: 'i-1', steps: { account: 'ok', mail: 'ok', placement: 'ok', roles: 'ok' }, skipped: [] }, warnings: [{ code: 'provisioning_incomplete', error: 'a sentence' }] })
  }
  if (u.pathname === '/') {
    if (String(req.headers.cookie ?? '').includes('session-token=stub-session')) return page(res, 'home')
    return redirect(res, '/auth/login?callbackUrl=%2F')
  }
  res.writeHead(404)
  res.end()
}

function run(script, argv, { stdin, env, evaluate = false } = {}) {
  return new Promise((resolve) => {
    const args = evaluate ? ['--input-type=module', '-e', readFileSync(script, 'utf8')] : [script, ...argv]
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(stdin ?? '')
  })
}

let server
let base
let dir
const file = (name) => join(dir, name)
// a second factor code is used once per time step: age the enrolment, so no case waits for the next step
const rested = () => utimesSync(file('totp'), new Date(0), new Date(0))
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kernel-token-test-'))
  writeFileSync(file('pw'), `${TYPED}\n`)
  writeFileSync(file('client-secret'), `${CLIENT_SECRET}\n`)
  server = http.createServer((req, res) => void stub(req, res))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

const tokenArgs = (acr, extra = []) => [
  'token', '--app', `https://${HOST}`, '--realm-url', REALM, '--user', USER,
  '--password-file', file('pw'), '--totp-secret-file', file('totp'),
  '--client-secret-file', file('client-secret'), '--acr', acr, '--token-out', file(`token-${acr}`),
  '--resolve', `${HOST}=${base}`, ...extra,
]

describe('kernel-token token', () => {
  it('gets a level 1 token by a code flow with PKCE, enrolling the second factor on the way', async () => {
    seen.wantEnrol = true
    const r = await run(TOKEN_SCRIPT, tokenArgs('loa1'))
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout)
    assert.deepEqual(
      { acr: out.acr, iss: out.iss, azp: out.azp, aud: out.aud, authTime: out.authTime, lifetime: out.lifetime },
      { acr: 'loa1', iss: REALM, azp: 'gremion-ui', aud: ['gremion-ui', 'gremion-kernel-api'], authTime: true, lifetime: 300 },
    )
    const a = seen.authorize.at(-1)
    assert.equal(a.client_id, 'gremion-ui')
    assert.equal(a.response_type, 'code')
    assert.equal(a.code_challenge_method, 'S256')
    assert.equal(a.redirect_uri, `https://${HOST}/auth/callback/keycloak`)
    assert.equal(a.acr_values, 'loa1')
    assert.equal(seen.enrolled, 1)
    assert.equal(readFileSync(file('totp'), 'utf8').trim(), TOTP_SECRET)
    const token = readFileSync(file('token-loa1'), 'utf8').trim()
    assert.equal(token.split('.').length, 3)
    for (const secret of [token, token.split('.')[1], TYPED, CLIENT_SECRET, TOTP_SECRET]) {
      assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret), 'a secret reached the output')
    }
  })

  it('asks for level 2 by acr_values with a fresh login and passes the second factor', async () => {
    rested()
    const r = await run(TOKEN_SCRIPT, tokenArgs('loa2'))
    assert.equal(r.status, 0, r.stderr)
    assert.equal(JSON.parse(r.stdout).acr, 'loa2')
    assert.equal(seen.authorize.at(-1).acr_values, 'loa2')
    assert.equal(seen.authorize.at(-1).max_age, '300')
    assert.equal(seen.otp, 1)
    assert.ok(existsSync(file('token-loa2')))
  })

  it('fails, naming the error alone, when the token endpoint refuses', async () => {
    writeFileSync(file('wrong-secret'), 'not-the-secret\n')
    const args = tokenArgs('loa1')
    args[args.indexOf('--client-secret-file') + 1] = file('wrong-secret')
    args[args.indexOf('--token-out') + 1] = file('token-refused')
    const r = await run(TOKEN_SCRIPT, args)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /unauthorized_client/)
    assert.ok(!existsSync(file('token-refused')))
    assert.ok(!r.stderr.includes('not-the-secret'))
  })
})

describe('kernel-token token, what it refuses and what it keeps', () => {
  it('takes no code that comes back with another state', async () => {
    seen.otherState = 'not-of-this-request'
    const before = seen.tokenPosts.length
    const args = tokenArgs('loa1')
    args[args.indexOf('--token-out') + 1] = file('token-other-state')
    const r = await run(TOKEN_SCRIPT, args)
    seen.otherState = undefined
    assert.equal(r.status, 1)
    assert.match(r.stderr, /without a code of this request/)
    assert.equal(seen.tokenPosts.length, before, 'the code was exchanged')
    assert.ok(!existsSync(file('token-other-state')))
  })

  it('keeps the value it enrols, in place of one an unfinished enrolment left on file', async () => {
    writeFileSync(file('left-totp'), `${LEFT_TOTP}\n`)
    seen.wantEnrol = true
    seen.enrolValue = NEXT_TOTP
    const args = tokenArgs('loa1')
    args[args.indexOf('--totp-secret-file') + 1] = file('left-totp')
    args[args.indexOf('--token-out') + 1] = file('token-enrolled-again')
    const r = await run(TOKEN_SCRIPT, args)
    seen.enrolValue = undefined
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(file('left-totp'), 'utf8').trim(), NEXT_TOTP)
    assert.ok(!r.stdout.includes(NEXT_TOTP) && !r.stderr.includes(NEXT_TOTP))
  })
})

describe('kernel-token invite', () => {
  it('signs in with the step-up the app asks for and POSTs to the members API as that session', async () => {
    rested()
    writeFileSync(file('invite.json'), JSON.stringify({ firstName: 'Proof', lastName: 'Invited', email: 'roles+proof-x-invited@proof.test', language: 'de' }))
    const r = await run(TOKEN_SCRIPT, [
      'invite', '--app', `https://${HOST}`, '--realm-url', REALM, '--user', USER,
      '--password-file', file('pw'), '--totp-secret-file', file('totp'), '--body-file', file('invite.json'),
      '--resolve', `${HOST}=${base}`,
    ])
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), { status: 201, result: 'created', code: null, steps: { account: 'ok', mail: 'ok', placement: 'ok', roles: 'ok' }, warnings: ['provisioning_incomplete'] })
    assert.equal(seen.authorize.at(-1).acr_values, 'loa2')
    assert.equal(seen.authorize.at(-1).max_age, '300')
    assert.equal(seen.invite.origin, `https://${HOST}`)
    assert.equal(seen.invite.body.email, 'roles+proof-x-invited@proof.test')
    assert.ok(!r.stdout.includes('stub-session') && !r.stderr.includes('stub-session'))
  })
})

describe('kernel-token tamper', () => {
  it('changes one character inside the signature and nothing else', async () => {
    // as long as an RS256 signature (342 characters): the last character carries bits no byte uses, so
    // changing only those would leave the signature as it was
    writeFileSync(file('good'), `${b64({ alg: 'RS256' })}.${b64({ sub: 'u-1' })}.${'S'.repeat(341)}B\n`)
    const r = await run(TOKEN_SCRIPT, ['tamper', '--in', file('good'), '--out', file('bad')])
    assert.equal(r.status, 0, r.stderr)
    const good = readFileSync(file('good'), 'utf8').trim().split('.')
    const bad = readFileSync(file('bad'), 'utf8').trim().split('.')
    assert.deepEqual(bad.slice(0, 2), good.slice(0, 2))
    assert.equal(bad[2].length, good[2].length)
    const changed = bad[2].split('').filter((c, i) => c !== good[2][i])
    assert.equal(changed.length, 1)
    assert.notEqual(Buffer.from(bad[2], 'base64url').toString('hex'), Buffer.from(good[2], 'base64url').toString('hex'))
  })
})

describe('kernel-call (run with node -e, as inside the app container)', () => {
  const TRUST = 'stub-proxy-trust-value-0123456789'
  let api
  let apiUrl
  const got = []
  before(async () => {
    api = http.createServer(async (req, res) => {
      const text = await body(req)
      got.push({ method: req.method, url: req.url, headers: req.headers, body: text })
      if (req.url === '/api/v1/authz/grants') {
        res.writeHead(401, { 'content-type': 'application/problem+json' })
        return res.end(JSON.stringify({ type: 'urn:gremion:problem:insufficient-user-authentication', status: 401, detail: 'no' }))
      }
      if (req.url.startsWith('/api/v1/bodies/')) return json(res, 201, { id: '0b7c2e1a-3f4d-4a5b-8c6d-7e8f9a0b1c2d', rowVersion: 1 })
      return json(res, 200, { locale: 'follow_customer', secretish: 'do-not-print' })
    })
    await new Promise((r) => api.listen(0, '127.0.0.1', r))
    apiUrl = `http://127.0.0.1:${api.address().port}`
  })
  after(() => api.close())

  const call = (input, env = {}) =>
    run(CALL_SCRIPT, [], { evaluate: true, stdin: JSON.stringify(input), env: { KERNEL_API_URL: apiUrl, TENANT_PROXY_SHARED_SECRET: TRUST, ...env } })

  it('sends host, x-forwarded-host, the proxy trust and the bearer as the app does, and prints status and type only', async () => {
    const r = await call({ host: HOST, token: 'aaa.bbb.ccc', method: 'GET', path: '/api/v1/persons/me/preference' })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), { status: 200, type: null, id: null })
    const q = got.at(-1)
    assert.equal(q.headers.host, HOST)
    assert.equal(q.headers['x-forwarded-host'], HOST)
    assert.equal(q.headers['x-proxy-trust'], TRUST)
    assert.equal(q.headers.authorization, 'Bearer aaa.bbb.ccc')
  })

  it('posts a JSON body and prints the id of a write', async () => {
    const r = await call({ host: HOST, token: 'aaa.bbb.ccc', method: 'POST', path: '/api/v1/bodies/b1/memberships', body: { voting: false } })
    assert.deepEqual(JSON.parse(r.stdout), { status: 201, type: null, id: '0b7c2e1a-3f4d-4a5b-8c6d-7e8f9a0b1c2d' })
    assert.equal(got.at(-1).headers['content-type'], 'application/json')
    assert.equal(got.at(-1).body, '{"voting":false}')
  })

  it('names the problem type of a refusal and never prints a token or the trust value', async () => {
    const r = await call({ host: HOST, token: 'aaa.bbb.ccc', method: 'POST', path: '/api/v1/authz/grants', body: {} })
    assert.deepEqual(JSON.parse(r.stdout), { status: 401, type: 'insufficient-user-authentication', id: null })
    for (const secret of ['aaa.bbb.ccc', TRUST]) assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret))
  })

  it('answers status 0 with the error code when nothing listens', async () => {
    const r = await call({ host: HOST, token: 't', method: 'GET', path: '/healthz' }, { KERNEL_API_URL: 'http://127.0.0.1:1' })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), { status: 0, type: 'ECONNREFUSED', id: null })
  })
})
