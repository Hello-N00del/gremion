// The "sign in again" before a deletion (gremion-ui /auth/confirm): a person with a live SSO session at level 1 who is sent to the authorize
// endpoint with prompt=login&max_age=0 and no acr_values gets the password form again, not a code, and the tokens of that second sign-in state a
// newer auth_time. gremion-ui reads that claim as user.signInAt (requireRecentSignIn).
// A REAL Keycloak 26.6.1 imports the realm template. Scratch container reauth-kc-*, 127.0.0.1 only, removed by name. Run with the integration
// config (needs Docker).
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const REALM_FILE = fileURLToPath(new URL('../../../../docker/keycloak/realm-export.base.json', import.meta.url))
const THEME_DIR = fileURLToPath(new URL('../../../../docker/keycloak/themes/gremion', import.meta.url))
const IMAGE = 'quay.io/keycloak/keycloak:26.6.1'
const NAME = `reauth-kc-${String(process.pid)}-${randomBytes(3).toString('hex')}`
const LABEL = 'reauth-prompt'
const STALE_MS = 60 * 60 * 1000
const REALM = 'reauth'
const CLIENT = 'gremion-ui'
const SECRET = 'x'.repeat(24)
const REDIRECT = 'http://localhost:3000/auth/callback/keycloak'
const USER = { username: 'reauth', password: 'reauth-pass-1234' }
const tmp = mkdtempSync(join(tmpdir(), 'reauth-'))
let base = ''

function docker(args: string[], allowFail = false): string {
  const r = spawnSync('docker', args, { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
  if (r.status !== 0 && !allowFail) throw new Error(`docker ${args[0]} (status ${String(r.status)}): ${r.error?.message ?? ''} ${(r.stderr || '').slice(-400)}`)
  return (r.stdout || '').trim()
}

/** Remove labelled containers older than STALE_MS: leftovers of killed runs. A concurrent run's container is young, so it stays. */
function sweepStale(): void {
  const ids = docker(['ps', '-aq', '--filter', `label=${LABEL}`], true).split(/\r?\n/).filter(Boolean)
  if (ids.length === 0) return
  for (const line of docker(['inspect', '-f', '{{.Id}} {{.Created}}', ...ids], true).split(/\r?\n/)) {
    const [id, created] = line.split(' ')
    const at = Date.parse(created ?? '')
    if (id && Number.isFinite(at) && Date.now() - at > STALE_MS) docker(['rm', '-f', '-v', id], true)
  }
}

/** The template with placeholders filled and a password-only user (test copy only; the repo file is untouched). */
function realm() {
  const raw = readFileSync(REALM_FILE, 'utf8')
    .replaceAll('__REALM_NAME__', REALM)
    .replaceAll('__APEX_DOMAIN__', 'localhost')
    .replaceAll('__SSL_REQUIRED__', 'none')
    .replace(/__[A-Z_]*SECRET__|__SMTP_PASSWORD__/g, SECRET)
    .replaceAll('__SMTP_PORT__', '25')
    .replaceAll('__SMTP_FROM__', 'reauth@example.org')
    .replaceAll('__SMTP_HOST__', 'localhost')
    .replace(/__SMTP_[A-Z]+__/g, 'false')
  const doc = JSON.parse(raw)
  doc.users.push({
    username: USER.username, enabled: true, emailVerified: true, email: 'reauth@example.org', firstName: 'Re', lastName: 'Auth',
    credentials: [{ type: 'password', value: USER.password, temporary: false }],
  })
  return doc
}

/** A cookie-keeping, non-following browser: enough for Keycloak's login forms. */
async function browse(url: string, jar: Map<string, string>, body?: URLSearchParams) {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    redirect: 'manual',
    headers: { ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body,
  })
  for (const sc of res.headers.getSetCookie()) {
    const pair = sc.split(';')[0]!
    const eq = pair.indexOf('=')
    jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
  }
  return res
}

/**
 * One authorize request with `extra` parameters. Ends at the redirect back to the app; a password form on the way is filled in.
 * Answers the code, the PKCE verifier and whether the password was asked for.
 */
async function authorize(jar: Map<string, string>, extra: Record<string, string> = {}) {
  const verifier = randomBytes(32).toString('base64url')
  let url = `${base}/realms/${REALM}/protocol/openid-connect/auth?${new URLSearchParams({
    client_id: CLIENT, response_type: 'code', scope: 'openid', redirect_uri: REDIRECT, state: randomBytes(8).toString('hex'),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...extra,
  }).toString()}`
  let res = await browse(url, jar)
  let askedForPassword = false
  for (let round = 0; round < 6; round++) {
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      const next = new URL(location, url)
      if (next.href.startsWith(REDIRECT)) {
        const code = next.searchParams.get('code')
        if (!code) throw new Error(`the sign-in ended without a code: ${next.search}`)
        return { code, verifier, askedForPassword }
      }
      url = next.href
      res = await browse(url, jar)
      continue
    }
    const html = await res.text()
    const form = /<form[^>]*\baction="([^"]+)"/i.exec(html)
    if (res.status !== 200 || !form || !/name="password"/.test(html)) throw new Error(`no password form (status ${String(res.status)})`)
    if (askedForPassword) throw new Error('the password was not accepted')
    askedForPassword = true
    url = new URL(form[1]!.replaceAll('&amp;', '&'), url).href
    res = await browse(url, jar, new URLSearchParams(USER))
  }
  throw new Error('the sign-in never ended')
}

const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString('utf8')) as { iat: number; auth_time?: number }

/** Exchange the code; `authTime` comes from the access token or, as gremion-ui reads it, from the id token. */
async function tokens(grant: { code: string; verifier: string }) {
  const res = await fetch(`${base}/realms/${REALM}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: CLIENT, client_secret: SECRET, redirect_uri: REDIRECT, code: grant.code, code_verifier: grant.verifier,
    }),
  })
  const body = (await res.json()) as { access_token?: string; id_token?: string; error?: string }
  if (!body.access_token || !body.id_token) throw new Error(`token exchange failed (${String(res.status)}): ${body.error ?? ''}`)
  const access = claims(body.access_token)
  return { iat: access.iat, authTime: access.auth_time ?? claims(body.id_token).auth_time, accessAuthTime: access.auth_time }
}

beforeAll(async () => {
  const dir = join(tmp, 'import')
  mkdirSync(dir)
  writeFileSync(join(dir, `${REALM}.json`), JSON.stringify(realm()))
  sweepStale()
  docker(['create', '--name', NAME, '--label', LABEL, '-p', '127.0.0.1::8080', '-e', 'KC_BOOTSTRAP_ADMIN_USERNAME=a', '-e', 'KC_BOOTSTRAP_ADMIN_PASSWORD=a', IMAGE, 'start-dev', '--import-realm'])
  docker(['cp', dir, `${NAME}:/opt/keycloak/data/import`])
  docker(['cp', THEME_DIR, `${NAME}:/opt/keycloak/themes/gremion`])
  docker(['start', NAME])
  base = `http://127.0.0.1:${docker(['port', NAME, '8080/tcp']).split('\n')[0]!.split(':').pop()}`
  const deadline = Date.now() + 100_000
  while (Date.now() < deadline) {
    const ok = await fetch(`${base}/realms/${REALM}/.well-known/openid-configuration`).then((r) => r.ok, () => false)
    if (ok) return
    await new Promise((r) => setTimeout(r, 2000))
  }
  throw new Error(`Keycloak never served realm ${REALM}\n${docker(['logs', '--tail', '25', NAME], true)}`)
}, 150_000)

afterAll(() => {
  docker(['rm', '-f', '-v', NAME], true)
  rmSync(tmp, { recursive: true, force: true })
})

describe('sign in again with prompt=login and max_age=0', () => {
  it('asks a signed-in person for the password again and states the newer sign-in time', async () => {
    const jar = new Map<string, string>()
    const first = await authorize(jar)
    expect(first.askedForPassword).toBe(true)
    const firstTokens = await tokens(first)

    await new Promise((r) => setTimeout(r, 3000))
    // control: the SSO session is live, a plain request gets a code at once, and its tokens keep the first sign-in time
    const silent = await authorize(jar)
    expect(silent.askedForPassword).toBe(false)
    expect((await tokens(silent)).accessAuthTime, 'a code without a password keeps the old sign-in time').toBe(firstTokens.accessAuthTime)

    const again = await authorize(jar, { prompt: 'login', max_age: '0' })
    expect(again.askedForPassword, 'the SSO session alone must not produce a code').toBe(true)
    const { authTime, accessAuthTime: accessAt } = await tokens(again)
    expect(authTime, 'the tokens of this sign-in carry auth_time').toBeTypeOf('number')
    expect(authTime!).toBeGreaterThan(firstTokens.authTime ?? firstTokens.iat)
    // the kernel reads the access token only
    expect(accessAt, 'the access token carries auth_time').toBeTypeOf('number')
    expect(accessAt!).toBeGreaterThan(firstTokens.accessAuthTime!)
  })
})
