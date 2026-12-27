// node --test test/host/fixtures/customer-provision/panel-session-signin.test.mjs
//
// `panel-session.mjs signin` against a stub of the Q16 shape: the customer's
// realm lives on the customer's OWN host (https://<host>/auth/realms/<slug>),
// the same host gremion-ui answers on. The driver must keep going through
// Keycloak's pages on that host and stop only when the browser is back on an
// APPLICATION path of it (review r4 HIGH: the old predicate stopped on
// Keycloak's first login page, so no password or OTP was ever sent). The CLI
// is run exactly as customer-provision-proof.sh's customer-admins phase runs
// it, --title included.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { dirname, join } from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { totp } from './panel-session.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'panel-session.mjs')
const HOST = 'rat.proof-x.test'
const SLUG = 'proof-x'
const REALM = `https://${HOST}/auth/realms/${SLUG}`
const USER = 'roles+proof-x-it@proof.test'
const PASSWORD = 'Admin-stub-Aa1!'
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DP'
const TITLE = 'Übersicht'

/** What the stub saw, for the assertions. */
const seen = { password: null, otp: null, dashboard: 0 }

function body(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))))
  })
}
const page = (res, html, headers = {}) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers })
  res.end(html)
}
const redirect = (res, location, headers = {}) => {
  res.writeHead(302, { location, ...headers })
  res.end()
}

/** gremion-ui and Keycloak on ONE host, as the realm router of Q16 serves them. */
async function stub(req, res) {
  const u = new URL(req.url, `https://${HOST}`)
  const cookie = req.headers.cookie ?? ''
  if (req.headers.host !== HOST) return redirect(res, 'https://wrong-host.invalid/')
  const kc = `/auth/realms/${SLUG}`
  // ── Keycloak ─────────────────────────────────────────────────────────────
  if (u.pathname === `${kc}/protocol/openid-connect/auth`) {
    const state = u.searchParams.get('state')
    return page(res, `<html><head><title>Anmelden</title></head><body>
      <form id="kc-form-login" action="${kc}/login-actions/authenticate?session_code=s1&amp;state=${state}" method="post">
      <input name="username" value=""><input name="password" type="password"><input name="credentialId" type="hidden" value="">
      </form></body></html>`, { 'set-cookie': 'KC_RESTART=r; Path=/auth/realms/proof-x/' })
  }
  if (u.pathname === `${kc}/login-actions/authenticate` && req.method === 'POST') {
    const f = await body(req)
    if (u.searchParams.get('execution') === 'otp') {
      seen.otp = f.get('otp')
      if (f.get('otp') !== totp(Buffer.from(SECRET, 'utf8'))) return page(res, '<form action="x"><input name="otp"></form><span id="input-error-otp">falsch</span>')
      return redirect(res, `https://${HOST}/auth/callback/keycloak?state=${u.searchParams.get('state')}&code=c0de&iss=${encodeURIComponent(REALM)}`)
    }
    seen.password = `${f.get('username')}:${f.get('password')}`
    if (f.get('username') !== USER || f.get('password') !== PASSWORD) return page(res, '<form action="x"><input name="username"><input name="password"></form>')
    // Keycloak redirects within its OWN paths on the same host before the OTP form.
    return redirect(res, `${kc}/login-actions/authenticate?execution=otp&state=${u.searchParams.get('state')}`)
  }
  if (u.pathname === `${kc}/login-actions/authenticate` && u.searchParams.get('execution') === 'otp') {
    return page(res, `<html><body><form id="kc-otp-login-form" action="${kc}/login-actions/authenticate?execution=otp&amp;state=${u.searchParams.get('state')}" method="post">
      <input name="otp" autocomplete="one-time-code"><input type="hidden" name="selectedCredentialId" value="cred-1"></form></body></html>`)
  }
  if (u.pathname.startsWith('/auth/resources/')) return page(res, '')
  // ── gremion-ui ───────────────────────────────────────────────────────────
  if (u.pathname === '/' && req.method === 'GET') {
    if (!cookie.includes('authjs.session-token=s3ss')) return redirect(res, '/auth/login')
    seen.dashboard += 1
    return page(res, `<html><head><title>${TITLE} – Gremion</title></head><body>dashboard</body></html>`)
  }
  if (u.pathname === '/auth/csrf' && csrfDisabled) {
    res.writeHead(404)
    return res.end()
  }
  if (u.pathname === '/auth/csrf') {
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'authjs.csrf-token=t0k; Path=/' })
    return res.end(JSON.stringify({ csrfToken: 't0k' }))
  }
  if (u.pathname === '/auth/signin/keycloak' && req.method === 'POST') {
    const f = await body(req)
    if (csrfDisabled) {
      // gremion-ui's csrfOriginGuard: a same-origin Origin, and Auth.js wants no token
      if (req.headers.origin !== `https://${HOST}` || f.has('csrfToken')) return redirect(res, '/auth/error')
    } else if (f.get('csrfToken') !== 't0k') return redirect(res, '/auth/error')
    const az = new URL(`${REALM}/protocol/openid-connect/auth`)
    az.searchParams.set('client_id', 'gremion-ui')
    az.searchParams.set('response_type', 'code')
    az.searchParams.set('redirect_uri', `https://${HOST}/auth/callback/keycloak`)
    az.searchParams.set('state', 'st8')
    return redirect(res, az.toString())
  }
  if (u.pathname === '/auth/callback/keycloak') {
    if (u.searchParams.get('code') !== 'c0de' || u.searchParams.get('iss') !== REALM) return redirect(res, '/auth/error')
    return redirect(res, `https://${HOST}/`, { 'set-cookie': 'authjs.session-token=s3ss; Path=/; HttpOnly' })
  }
  res.writeHead(404)
  res.end('not found')
}

let server
// gremion-ui's real mode: Auth.js with its CSRF check disabled (no /auth/csrf; Origin is the check)
let csrfDisabled = false
let base
let dir
before(async () => {
  server = http.createServer((req, res) => {
    stub(req, res).catch((e) => {
      res.writeHead(500)
      res.end(String(e))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
  dir = mkdtempSync(join(HERE, '..', '..', '..', '..', '.scratch', 'signin-'))
  writeFileSync(join(dir, 'pw'), `${PASSWORD}\n`)
  writeFileSync(join(dir, 'totp'), `${SECRET}\n`)
  // the enrolment was long ago: no wait for a fresh TOTP step
  const old = new Date(Date.now() - 3_600_000)
  utimesSync(join(dir, 'totp'), old, old)
})
after(() => {
  server?.close()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

function run(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (err += c))
    child.on('close', (code) => resolve({ code, out, err }))
  })
}

describe('panel-session signin, realm on the app host (Q16)', () => {
  it('drives password + OTP through Keycloak on the same host and ends 200 on / with the PageTitle', async () => {
    seen.password = null
    seen.otp = null
    seen.dashboard = 0
    const r = await run([
      'signin', '--app', `https://${HOST}`, '--realm-url', REALM, '--user', USER,
      '--password-file', join(dir, 'pw'), '--totp-secret-in', join(dir, 'totp'),
      '--title', TITLE, '--resolve', `${HOST}=${base}`,
    ])
    assert.equal(r.code, 0, `signin failed: ${r.err} ${r.out}`)
    assert.equal(seen.password, `${USER}:${PASSWORD}`, 'the password was never sent to Keycloak')
    assert.ok(seen.otp, 'the OTP was never sent to Keycloak')
    assert.equal(seen.dashboard, 1, 'the dashboard was never served')
    const out = JSON.parse(r.out.trim().split('\n').pop())
    assert.equal(out.status, 200)
    assert.equal(out.path, '/')
    assert.equal(out.title, true)
    assert.deepEqual(out.kinds, ['password', 'otp'])
    assert.equal(out.authorize, `${REALM}/protocol/openid-connect/auth`)
  })

  it('signs in against an app whose Auth.js CSRF check is disabled (no /auth/csrf, Origin only), as gremion-ui runs (#50)', async () => {
    csrfDisabled = true
    seen.dashboard = 0
    try {
      const r = await run([
        'signin', '--app', `https://${HOST}`, '--realm-url', REALM, '--user', USER,
        '--password-file', join(dir, 'pw'), '--totp-secret-in', join(dir, 'totp'),
        '--title', TITLE, '--resolve', `${HOST}=${base}`,
      ])
      assert.equal(r.code, 0, `signin failed: ${r.err} ${r.out}`)
      assert.equal(seen.dashboard, 1, 'the dashboard was never served')
    } finally {
      csrfDisabled = false
    }
  })

  it('the rehearsal form stops at the callback on the SAME host, never on a Keycloak redirect', async () => {
    const az = `${REALM}/protocol/openid-connect/auth?client_id=rehearsal-app&response_type=code&state=t043&redirect_uri=${encodeURIComponent(`https://${HOST}/auth/callback/keycloak`)}`
    const r = await run([
      'signin', '--app', `https://${HOST}`, '--authorize-url', az, '--stop-host', HOST, '--realm-url', REALM, '--user', USER,
      '--password-file', join(dir, 'pw'), '--totp-secret-in', join(dir, 'totp'), '--resolve', `${HOST}=${base}`,
    ])
    assert.equal(r.code, 0, `signin failed: ${r.err} ${r.out}`)
    const out = JSON.parse(r.out.trim().split('\n').pop())
    assert.equal(out.callback, `https://${HOST}/auth/callback/keycloak`)
    assert.equal(out.code, true)
    assert.equal(out.iss, REALM)
    assert.deepEqual(out.kinds, ['password', 'otp'])
  })

  it('a sign-in whose page title is not the dashboard fails', async () => {
    const r = await run([
      'signin', '--app', `https://${HOST}`, '--realm-url', REALM, '--user', USER,
      '--password-file', join(dir, 'pw'), '--totp-secret-in', join(dir, 'totp'),
      '--title', 'Mitglieder', '--resolve', `${HOST}=${base}`,
    ])
    assert.equal(r.code, 1)
  })

  it('--title is required for the gremion-ui form', async () => {
    const r = await run([
      'signin', '--app', `https://${HOST}`, '--realm-url', REALM, '--user', USER,
      '--password-file', join(dir, 'pw'), '--totp-secret-in', join(dir, 'totp'), '--resolve', `${HOST}=${base}`,
    ])
    assert.equal(r.code, 1)
    assert.match(r.err, /--title is required/)
  })
})

// ── a forgotten password (phase customer-reset) ──────────────────────────
// A stand-in that refuses like Keycloak 26.6.1: the reset page answers "sent" whether or not it mails anybody
// (ResetCredentialChooseUser, ResetCredentialEmail), a signed-in browser is not asked for a name, a link works once,
// and a wrong password, a wrong code, a used device name or a request without its session are turned down. Behind the
// link an account with a second factor sets up a new one first and the password after it. After a
// sign-in that was asked for again, that page shows the notice to sign in again instead of the sentence about a mail.
const SENT = 'Du solltest in Kürze eine E-Mail mit weiteren Anweisungen erhalten.'
const AGAIN = 'Bitte melde dich erneut an, um fortzufahren.'
const FORGOT = 'Passwort vergessen?'
const KC = `/auth/realms/${SLUG}`
const NEW_SECRET = 'NEWSTUBSECRETNEWSTUBSECRET'
const RESET_PASSWORD = 'Admin-new-Aa1!'

const fresh = () => ({
  users: [
    { id: 'u1', username: 'n-7f3a', email: USER, enabled: true, password: PASSWORD, otps: [{ id: 'c1', label: 'proof', secret: SECRET }] },
    { id: 'u2', username: 'n-off', email: 'roles+off@proof.test', enabled: false, password: PASSWORD, otps: [] },
    { id: 'u3', username: 'n-plain', email: 'roles+plain@proof.test', enabled: true, password: PASSWORD, otps: [] },
  ],
  sessions: new Map(), // tab -> { prompt, acr, state }
  links: new Map(), // key -> { user, used }
  outbox: [], // the user ids a reset mail went to
  otpPosts: 0,
  authorizeQueries: [],
  noForgotLink: false,
  foreignForgotLink: false,
  linkEndsOnApp: false,
  unknownNameSentence: null, // a service that answers differently where it mails nobody
  namedNotice: ['success', SENT], // what the page shows once a name was sent
  signedInNotice: ['info', AGAIN], // what it shows where the password was asked for again
  appDropsPrompt: false,
  signInEndsOnPage: false,
})
let kc = fresh()
let nextTab = 0

const stubForm = (action, inputs, alert) =>
  `<html><head><title>Anmelden · Rat</title></head><body>
   ${alert ? `<div class="auth-alert auth-alert-${alert[0]}">\n          <span class="ic">!</span>\n          <span>${alert[1]}</span>\n        </div>` : ''}
   <form class="auth-form" action="${action.replaceAll('&', '&amp;')}" method="post">${inputs}<button type="submit">Weiter</button></form></body></html>`

function loginPage(tab, alert, hideUser = false) {
  const href = kc.foreignForgotLink ? `https://elsewhere.invalid${KC}/login-actions/reset-credentials?tab_id=${tab}` : `${KC}/login-actions/reset-credentials?client_id=gremion-ui&amp;tab_id=${tab}`
  const forgot = kc.noForgotLink ? '' : `<a href="${href}">${FORGOT}</a>`
  return stubForm(
    `${KC}/login-actions/authenticate?tab_id=${tab}`,
    `${hideUser ? '' : '<input id="username" name="username" value="">'}<label for="password">Passwort${forgot}</label><input id="password" name="password" type="password"><input type="hidden" name="credentialId" value="">`,
    alert,
  )
}

const cookieOf = (req, name) => new RegExp(`(?:^|; )${name}=([^;]+)`).exec(req.headers.cookie ?? '')?.[1] ?? null

async function resetStub(req, res) {
  const u = new URL(req.url, `https://${HOST}`)
  const identity = kc.users.find((x) => x.id === cookieOf(req, 'KEYCLOAK_IDENTITY'))
  const tab = u.searchParams.get('tab_id')
  const session = kc.sessions.get(tab)
  const bound = session && cookieOf(req, 'KC_AUTH') === tab
  const post = req.method === 'POST' ? await body(req) : null

  // ── the app ──
  if (u.pathname === '/') {
    if (!(req.headers.cookie ?? '').includes('authjs.session-token=s3ss')) return redirect(res, '/auth/login')
    return page(res, `<html><head><title>${TITLE} – Gremion</title></head><body>dashboard</body></html>`)
  }
  if (u.pathname === '/auth/signin/keycloak') {
    const az = new URL(`${REALM}/protocol/openid-connect/auth`)
    const asked = [...u.searchParams].filter(([k]) => !kc.appDropsPrompt || k !== 'prompt')
    az.search = new URLSearchParams([...asked, ['client_id', 'gremion-ui'], ['state', 'st8']]).toString()
    return redirect(res, az.toString())
  }
  if (u.pathname === '/auth/callback/keycloak') {
    if (u.searchParams.get('code') !== 'c0de') return redirect(res, '/auth/error')
    return redirect(res, '/', { 'set-cookie': 'authjs.session-token=s3ss; Path=/' })
  }
  const done = (userId) => {
    const headers = { 'set-cookie': `KEYCLOAK_IDENTITY=${userId}; Path=${KC}/` }
    return kc.signInEndsOnPage ? page(res, '<p>Angemeldet.</p>', headers) : redirect(res, `https://${HOST}/auth/callback/keycloak?code=c0de&state=st8`, headers)
  }

  // ── Keycloak ──
  if (u.pathname === `${KC}/protocol/openid-connect/auth`) {
    kc.authorizeQueries.push(u.searchParams.toString())
    const id = `t${++nextTab}`
    kc.sessions.set(id, { prompt: u.searchParams.get('prompt'), acr: u.searchParams.get('acr_values') })
    if (identity && u.searchParams.get('prompt') !== 'login') return done(identity.id)
    return page(res, loginPage(id, null, Boolean(identity)), { 'set-cookie': `KC_AUTH=${id}; Path=${KC}/` })
  }
  if (u.pathname.startsWith(`${KC}/login-actions/`) && u.pathname !== `${KC}/login-actions/action-token` && u.pathname !== `${KC}/login-actions/required-action`) {
    if (!bound) {
      res.writeHead(400, { 'content-type': 'text/html' })
      return res.end('<p>Cookie nicht gefunden.</p>')
    }
  }
  const sendReset = (user, notice) => {
    // one page for every outcome: unknown name, disabled account, or a mail on its way
    if (user?.enabled && user.email) {
      kc.outbox.push(user.id)
      kc.links.set(`k${kc.links.size + 1}`, { user: user.id, used: false })
    }
    return page(res, loginPage(tab, !user && kc.unknownNameSentence ? ['success', kc.unknownNameSentence] : notice))
  }
  if (u.pathname === `${KC}/login-actions/reset-credentials`) {
    if (identity) return sendReset(identity, kc.signedInNotice)
    return page(res, stubForm(`${KC}/login-actions/reset-submit?tab_id=${tab}`, '<input id="username" name="username" value="">'))
  }
  if (u.pathname === `${KC}/login-actions/reset-submit`) {
    if (post.has('password')) return page(res, 'a password was sent to the reset form')
    const typed = post.get('username')
    return sendReset(kc.users.find((x) => x.username === typed || x.email === typed), kc.namedNotice)
  }
  if (u.pathname === `${KC}/login-actions/authenticate`) {
    if (u.searchParams.get('step') === 'otp') {
      const user = kc.users.find((x) => x.id === u.searchParams.get('user'))
      kc.otpPosts++
      const chosen = user.otps.find((c) => c.id === post.get('selectedCredentialId')) ?? user.otps[0]
      if (post.get('otp') !== totp(Buffer.from(chosen.secret, 'utf8'))) return page(res, otpPage(tab, user, ['error', 'Ungültiger Einmalcode.']))
      return done(user.id)
    }
    const user = identity ?? kc.users.find((x) => x.username === post.get('username') || x.email === post.get('username'))
    if (!user || post.get('password') !== user.password) return page(res, loginPage(tab, ['error', 'Ungültiger Benutzername oder Passwort.'], Boolean(identity)))
    if (session.acr === 'loa2' && user.otps.length) return page(res, otpPage(tab, user, null))
    return done(user.id)
  }
  if (u.pathname === `${KC}/login-actions/action-token`) {
    const link = kc.links.get(u.searchParams.get('key'))
    if (!link || link.used) return page(res, '<p>Der Link ist nicht mehr gültig.</p>')
    link.used = true
    // an account with a second factor sets up a new one first, then the password
    const hasFactor = kc.users.find((x) => x.id === link.user).otps.length > 0
    return page(res, (hasFactor ? totpPage : passwordPage)(u.searchParams.get('key'), null))
  }
  if (u.pathname === `${KC}/login-actions/required-action`) {
    const link = kc.links.get(u.searchParams.get('key'))
    if (!link?.used) return page(res, '<p>Sitzung abgelaufen.</p>')
    const user = kc.users.find((x) => x.id === link.user)
    const end = () => (kc.linkEndsOnApp ? redirect(res, `https://${HOST}/auth/callback/keycloak?code=c0de`) : page(res, '<p>Dein Konto wurde aktualisiert.</p>'))
    const step = u.searchParams.get('execution')
    if (step === 'UPDATE_PASSWORD') {
      const pw = post.get('password-new')
      if (pw !== post.get('password-confirm') || pw === user.password) return page(res, passwordPage(u.searchParams.get('key'), ['error', 'Ungültiges Passwort.']))
      user.password = pw
      return end()
    }
    if (post.get('totp') !== totp(Buffer.from(post.get('totpSecret'), 'utf8'))) return page(res, totpPage(u.searchParams.get('key'), ['error', 'Ungültiger Einmalcode.']))
    if (user.otps.some((c) => c.label === post.get('userLabel'))) return page(res, totpPage(u.searchParams.get('key'), ['error', 'Gerätename bereits vergeben.']))
    user.otps.push({ id: `c${user.otps.length + 1}`, label: post.get('userLabel'), secret: post.get('totpSecret') })
    return page(res, passwordPage(u.searchParams.get('key'), null))
  }
  res.writeHead(404)
  res.end('not found')
}
const passwordPage = (key, alert) => stubForm(`${KC}/login-actions/required-action?execution=UPDATE_PASSWORD&key=${key}`, '<input name="password-new" type="password"><input name="password-confirm" type="password">', alert)
const totpPage = (key, alert) => stubForm(`${KC}/login-actions/required-action?execution=CONFIGURE_TOTP&key=${key}`, `<input type="hidden" name="totpSecret" value="${NEW_SECRET}"><input type="hidden" name="mode" value=""><input name="totp"><input name="userLabel">`, alert)
function otpPage(tab, user, alert) {
  // the gremion theme: the devices as radios, only where there is more than one
  const radios = user.otps.length > 1 ? user.otps.map((c, i) => `<label class="auth-check">\n <input type="radio" name="selectedCredentialId" value="${c.id}" ${i === 0 ? 'checked' : ''}/>\n ${c.label}\n </label>`).join('') : ''
  return stubForm(`${KC}/login-actions/authenticate?tab_id=${tab}&step=otp&user=${user.id}`, `${radios}<input name="otp">`, alert)
}

describe('panel-session, a forgotten password', () => {
  let srv
  let at
  let tmp
  const file = (n) => join(tmp, n)
  const web = () => ['--resolve', `${HOST}=${at}`]
  const json = (r) => JSON.parse(r.out.trim().split('\n').pop())
  const ask = (typed, extra = []) => run(['reset-ask', '--app', `https://${HOST}`, '--realm-url', REALM, '--link-text', FORGOT, '--says', SENT, '--ask', typed, ...extra, ...web()])
  const signIn = (pwFile, extra = []) => run(['signin', '--app', `https://${HOST}`, '--realm-url', REALM, '--user', USER, '--title', TITLE, '--password-file', pwFile, '--totp-secret-in', file('totp'), ...extra, ...web()])
  const follow = (key, extra = []) => {
    writeFileSync(file('link'), `${REALM}/login-actions/action-token?key=${key}&client_id=gremion-ui\n`)
    return run(['activate', '--link-file', file('link'), '--new-password-file', file('new-pw'), '--totp-secret-out', file('new-totp'), ...extra, ...web()])
  }
  const factor = (secretFile, label) => run(['factor', '--app', `https://${HOST}`, '--realm-url', REALM, '--user', USER, '--password-file', file('pw'), '--totp-secret-in', secretFile, '--otp-label', label, ...web()])

  before(async () => {
    srv = http.createServer((req, res) => {
      resetStub(req, res).catch((e) => {
        res.writeHead(500)
        res.end(String(e))
      })
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    at = `http://127.0.0.1:${srv.address().port}`
    tmp = mkdtempSync(join(HERE, '..', '..', '..', '..', '.scratch', 'reset-'))
  })
  beforeEach(() => {
    kc = fresh()
    const old = new Date(Date.now() - 3_600_000)
    for (const [n, v] of [['pw', PASSWORD], ['new-pw', RESET_PASSWORD], ['totp', SECRET], ['new-totp', NEW_SECRET]]) {
      writeFileSync(file(n), `${v}\n`)
      utimesSync(file(n), old, old)
    }
  })
  after(() => {
    srv?.close()
    if (tmp) rmSync(tmp, { recursive: true, force: true })
  })

  it('goes from the app to the link of the served page and reports the answer, naming no address', async () => {
    const r = await ask(USER)
    assert.equal(r.code, 0, r.err)
    assert.deepEqual(kc.outbox, ['u1'])
    const out = json(r)
    assert.equal(out.nameForm, true)
    assert.equal(out.says, true)
    assert.equal(out.alert, 'success')
    assert.equal(out.status, 200)
    assert.equal(out.ended, 'keycloak')
    assert.ok(!r.out.includes('@'), r.out)
  })
  it('gives the same page for a name nobody has, where no mail goes out', async () => {
    const known = json(await ask('n-7f3a'))
    const unknown = json(await ask('roles+nobody@proof.test'))
    const disabled = json(await ask('n-off'))
    assert.deepEqual(kc.outbox, ['u1'])
    assert.deepEqual(unknown, known)
    assert.deepEqual(disabled, known)
  })
  it('tells apart a page that does not carry the sentence: says false, and another hash', async () => {
    kc.unknownNameSentence = 'Diesen Namen kennt das System nicht.'
    const known = json(await ask('n-7f3a'))
    const unknown = json(await ask('roles+nobody@proof.test'))
    assert.equal(known.says, true)
    assert.equal(unknown.says, false)
    assert.match(unknown.page, /^[0-9a-f]{16}$/)
    assert.notEqual(unknown.page, known.page)
  })
  const signedIn = (extra = []) => ask(USER, ['--signed-in-user', USER, '--password-file', file('pw'), '--totp-secret-in', file('totp'), ...extra])
  it('fails, and asks for nothing, where the app does not have the password asked again', async () => {
    kc.appDropsPrompt = true
    const r = await signedIn()
    assert.equal(r.code, 1)
    assert.match(r.err, /did not ask the sign-in service for the password again/)
    assert.deepEqual(kc.outbox, [])
  })
  it('fails, and asks for nothing, where the sign-in before the question does not reach the application', async () => {
    kc.signInEndsOnPage = true
    const r = await signedIn()
    assert.equal(r.code, 1)
    assert.match(r.err, /did not end on the application/)
    assert.deepEqual(kc.outbox, [])
  })
  it('does not ask a signed-in person for a name: asked for the password again, the link mails that account', async () => {
    const r = await signedIn(['--or-says', AGAIN])
    assert.equal(r.code, 0, r.err)
    assert.equal(json(r).nameForm, false)
    assert.deepEqual(kc.outbox, ['u1'])
    assert.match(kc.authorizeQueries.at(-1), /prompt=login&max_age=0/)
    assert.equal(json(r).alert, 'info')
    assert.equal(json(r).says, false, 'the sentence about a mail is not on the page')
    assert.equal(json(r).orSays, true, 'the notice to sign in again is')
  })
  it('says which of the two sentences a signed-in person is shown, where it is the one about a mail', async () => {
    kc.signedInNotice = ['success', SENT]
    const out = json(await signedIn(['--or-says', AGAIN]))
    assert.equal(out.says, true)
    assert.equal(out.orSays, false)
  })
  it('takes neither sentence for a third one, and names the kind of the notice', async () => {
    kc.signedInNotice = ['info', 'Bitte bestätige zuerst deine Adresse.']
    const out = json(await signedIn(['--or-says', AGAIN]))
    assert.equal(out.says, false)
    assert.equal(out.orSays, false)
    assert.equal(out.alert, 'info')
  })
  it('takes the notice to sign in again for no mail on its way where no second sentence is given', async () => {
    kc.namedNotice = ['info', AGAIN]
    const out = json(await ask(USER))
    assert.equal(out.says, false)
    assert.ok(!('orSays' in out), JSON.stringify(out))
  })
  it('asks for nothing where the second sentence is empty, which every page would carry', async () => {
    const r = await signedIn(['--or-says', ''])
    assert.equal(r.code, 1)
    assert.match(r.err, /--or-says is required/)
    assert.deepEqual(kc.authorizeQueries, [])
    assert.deepEqual(kc.outbox, [])
  })
  it('fails where the sign-in page offers no such link, or one that leaves the realm', async () => {
    kc.noForgotLink = true
    const none = await ask(USER)
    assert.equal(none.code, 1)
    assert.match(none.err, /offers no link/)
    kc.noForgotLink = false
    kc.foreignForgotLink = true
    const away = await ask(USER)
    assert.equal(away.code, 1)
    assert.match(away.err, /not under/)
    assert.deepEqual(kc.outbox, [])
  })
  it('follows the mailed link and records the kinds of pages, under a device name of its own', async () => {
    await ask(USER)
    const same = await follow('k1')
    assert.equal(same.code, 1, 'a device name in use is turned down')
    assert.match(same.err, /the configure-totp form came back/)
    assert.equal(kc.users[0].otps.length, 1, 'and no second device is kept')
    assert.equal(kc.users[0].password, PASSWORD, 'and the password, asked for after it, is the old one')
    await ask(USER)
    writeFileSync(file('new-pw'), 'Admin-third-Aa1!\n')
    const r = await follow('k2', ['--totp-label', 'reset-1'])
    assert.equal(r.code, 0, r.err)
    assert.deepEqual(json(r).kinds, ['configure-totp', 'update-password'], 'the second factor comes first')
    assert.equal(json(r).ended, 'keycloak')
    assert.equal(kc.users[0].password, 'Admin-third-Aa1!')
  })
  it('asks of the link only the pages that are wanted', async () => {
    await ask('n-plain')
    const both = await follow('k1')
    assert.equal(both.code, 1)
    assert.deepEqual(json(both).kinds, ['update-password'], 'the page for the second factor is missing, nothing else')
    await ask('n-plain')
    writeFileSync(file('new-pw'), 'Admin-third-Aa1!\n')
    const r = await follow('k2', ['--require', 'update-password'])
    assert.equal(r.code, 0, r.err)
    assert.deepEqual(json(r).kinds, ['update-password'])
  })
  it('ends on the application where the link leads there', async () => {
    kc.linkEndsOnApp = true
    await ask(USER)
    const r = await follow('k1', ['--totp-label', 'reset-1'])
    assert.equal(r.code, 0, r.err)
    assert.equal(json(r).ended, 'app')
  })
  it('a used link sets nothing', async () => {
    await ask(USER)
    assert.equal((await follow('k1', ['--totp-label', 'reset-1'])).code, 0)
    writeFileSync(file('new-pw'), 'Admin-third-Aa1!\n')
    assert.equal((await follow('k1', ['--totp-label', 'reset-2'])).code, 1)
    assert.equal(kc.users[0].password, RESET_PASSWORD)
  })
  it('expects a refused password: green only when the service turns it down with its error line', async () => {
    writeFileSync(file('wrong'), 'Admin-wrong-Aa1!\n')
    const refused = await signIn(file('wrong'), ['--expect', 'password-refused'])
    assert.equal(refused.code, 0, refused.err)
    assert.equal(json(refused).refused, true)
    const taken = await signIn(file('pw'), ['--expect', 'password-refused'])
    assert.equal(taken.code, 1)
    assert.equal(json(taken).refused, false)
  })
  it('a form that comes back without an error line is not a refusal', async () => {
    const r = await new Promise((resolve) => {
      const quiet = http.createServer((req, res) => {
        const u = new URL(req.url, `https://${HOST}`)
        if (u.pathname === '/') return redirect(res, '/auth/login')
        if (u.pathname === '/auth/signin/keycloak') return redirect(res, `${REALM}/protocol/openid-connect/auth`)
        if (u.pathname === '/auth/csrf') {
          res.writeHead(404)
          return res.end()
        }
        return page(res, stubForm(`${KC}/login-actions/authenticate`, '<input name="username"><input name="password">'))
      })
      quiet.listen(0, '127.0.0.1', async () => {
        const other = `http://127.0.0.1:${quiet.address().port}`
        const out = await run(['signin', '--app', `https://${HOST}`, '--realm-url', REALM, '--user', USER, '--title', TITLE, '--password-file', file('pw'), '--totp-secret-in', file('totp'), '--expect', 'password-refused', '--resolve', `${HOST}=${other}`])
        quiet.close()
        resolve(out)
      })
    })
    assert.equal(r.code, 1)
    assert.match(r.err, /password form came back without an error line/)
  })
  it('tries one second factor once and says whether it was taken', async () => {
    kc.users[0].otps.push({ id: 'c2', label: 'reset-1', secret: NEW_SECRET })
    const first = await factor(file('totp'), 'proof')
    assert.equal(first.code, 0, first.err)
    assert.equal(json(first).otp, 'accepted')
    const second = await factor(file('new-totp'), 'reset-1')
    assert.equal(json(second).otp, 'accepted', second.err)
    kc.users[0].otps.shift()
    kc.users[0].otps.push({ id: 'c3', label: 'other', secret: 'YYYYYYYY' })
    kc.otpPosts = 0
    utimesSync(file('totp'), new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000))
    const gone = await factor(file('totp'), 'proof')
    assert.equal(json(gone).otp, 'not-offered', gone.err)
    assert.equal(kc.otpPosts, 0)
    writeFileSync(file('totp'), 'ZZZZZZZZ\n')
    const wrong = await factor(file('totp'), 'reset-1')
    assert.equal(json(wrong).otp, 'refused', wrong.err)
    assert.equal(kc.otpPosts, 1)
  })
})
