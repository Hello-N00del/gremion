#!/usr/bin/env node
// kernel-token.mjs -- the signed-in person of customer-provision-proof.sh's phase customer-kernel-token.
// Node built-ins only; the browser is panel-session.mjs's.
//
//   token --app <https://host> --realm-url <https://host/auth/realms/slug> --user <email> --password-file F
//         --totp-secret-file F --client-secret-file F --acr loa1|loa2 --token-out F
//         [--resolve host=base] [--insecure yes]
//     The authorization code flow of the client gremion-ui at the customer's own realm, through the edge: PKCE,
//     the level asked by acr_values (loa2 with a fresh login), the sign-in pages as a browser fills them, the code
//     taken from the redirect to the app's callback (never sent there) and exchanged with the client secret.
//     A CONFIGURE_TOTP page enrols a second factor and writes --totp-secret-file, also over one on file. The access token
//     goes to --token-out (0600); printed are only its acr, iss, azp, aud, lifetime and whether it has auth_time.
//
//   invite --app <https://host> --realm-url ... --user ... --password-file F --totp-secret-file F --body-file F
//         [--resolve host=base] [--insecure yes]
//     The app's own route: gremion-ui's sign-in with the parameters of its step-up page (acr_values=loa2,
//     max_age=300), then POST /api/members/invite with that session. Prints the status, the result, the failure
//     code, the steps and the warning codes.
//
//   tamper --in F --out F
//     The token of --in with one character of its signature changed.
//
// Secrets come from and go to FILES only; nothing secret is printed.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, utimesSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { appAuthorizeUrl, args, browserFrom, drive, need, onAppPage, readSecret, totpIn, writePrivate } from './panel-session.mjs'

const CLIENT = 'gremion-ui'
const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

/** Drives the sign-in pages from `authorize` until the browser is on an application page of `app`. */
async function signInPages(b, app, authorize, o) {
  const totpFile = need(o, 'totp-secret-file')
  const t = existsSync(totpFile) ? totpIn(totpFile) : { secret: null, usedAt: null }
  const r = await drive(b, await b.follow(authorize), {
    user: need(o, 'user'),
    password: readSecret(need(o, 'password-file')),
    totpSecret: t.secret,
    totpUsedAt: t.usedAt,
    // written whenever a page enrols one: a value left by an unfinished enrolment is not what Keycloak holds
    totpSecretOut: totpFile,
    lastName: 'Admin',
    until: (u) => onAppPage(app.hostname, u),
  })
  if (r.final) throw new Error(`the sign-in stopped on a Keycloak page after [${r.kinds.join(', ')}]`)
  // a code is refused a second time: the next sign-in waits for the next time step
  if (r.kinds.includes('otp') || r.kinds.includes('configure-totp')) utimesSync(totpFile, new Date(), new Date())
  return r
}

async function token(o) {
  const app = new URL(need(o, 'app'))
  const realmUrl = need(o, 'realm-url').replace(/\/$/, '')
  const acr = need(o, 'acr')
  const clientSecret = readSecret(need(o, 'client-secret-file'))
  const out = need(o, 'token-out')
  const verifier = randomBytes(32).toString('base64url')
  const state = randomBytes(16).toString('base64url')
  const redirectUri = `${app.origin}/auth/callback/keycloak`
  const authorize = new URL(`${realmUrl}/protocol/openid-connect/auth`)
  authorize.search = new URLSearchParams({
    client_id: CLIENT,
    response_type: 'code',
    scope: 'openid',
    redirect_uri: redirectUri,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    acr_values: acr,
    ...(acr === 'loa2' ? { max_age: '300' } : {}),
  }).toString()
  // stop before the callback: the code is exchanged here, not by the app
  const b = browserFrom({ ...o, 'stop-host': app.hostname })
  const r = await signInPages(b, app, authorize.toString(), o)
  const back = new URL(r.page.url)
  const code = back.searchParams.get('code')
  if (!code || back.searchParams.get('state') !== state) throw new Error(`the sign-in came back to ${back.pathname} without a code of this request`)
  const res = await b.request(`${realmUrl}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: FORM,
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: CLIENT, client_secret: clientSecret, code_verifier: verifier }),
  })
  let answer = {}
  try {
    answer = JSON.parse(await res.text())
  } catch {
    /* said below */
  }
  if (!answer.access_token) throw new Error(`the token endpoint answered ${res.status} ${answer.error ?? 'without a token'}`)
  writePrivate(out, `${answer.access_token}\n`)
  const c = JSON.parse(Buffer.from(answer.access_token.split('.')[1], 'base64url').toString('utf8'))
  console.log(JSON.stringify({ acr: c.acr ?? null, iss: c.iss ?? null, azp: c.azp ?? null, aud: [c.aud ?? []].flat(), authTime: typeof c.auth_time === 'number', lifetime: c.exp - c.iat, kinds: r.kinds }))
}

async function invite(o) {
  const app = new URL(need(o, 'app'))
  const realmUrl = need(o, 'realm-url').replace(/\/$/, '')
  const body = readFileSync(need(o, 'body-file'), 'utf8')
  const b = browserFrom(o)
  const authorize = await appAuthorizeUrl(b, app, '?acr_values=loa2&max_age=300')
  const az = new URL(authorize)
  if (`${az.origin}${az.pathname}` !== `${realmUrl}/protocol/openid-connect/auth`) throw new Error(`the authorization request goes to ${az.origin}${az.pathname}`)
  await signInPages(b, app, authorize, o)
  const res = await b.request(`${app.origin}/api/members/invite`, { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json', accept: 'application/json' }, body })
  let j = {}
  try {
    j = JSON.parse(await res.text())
  } catch {
    /* the status says enough */
  }
  // `error` is a sentence or a code; only a code is printed
  const errorCode = typeof j.error === 'string' && /^\w+$/.test(j.error) ? j.error : null
  console.log(JSON.stringify({ status: res.status, result: j.data?.result ?? null, code: j.data?.code ?? j.code ?? errorCode, steps: j.data?.steps ?? null, warnings: (j.warnings ?? []).map((w) => w.code) }))
}

async function tamper(o) {
  const [head, claims, signature] = readSecret(need(o, 'in')).split('.')
  if (!signature) throw new Error('--in holds no signed token')
  // a middle character: every bit of it is part of the signature (the last one need not be)
  const i = Math.floor(signature.length / 2)
  const other = signature[i] === 'A' ? 'B' : 'A'
  writePrivate(need(o, 'out'), `${head}.${claims}.${signature.slice(0, i)}${other}${signature.slice(i + 1)}\n`)
}

const VERBS = { token, invite, tamper }
const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const o = args()
  if (!Object.hasOwn(VERBS, o.verb)) {
    console.error('usage: kernel-token.mjs token|invite|tamper --...')
    process.exit(2)
  }
  VERBS[o.verb](o).catch((err) => {
    console.error(`[kernel-token] FAILED: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  })
}
