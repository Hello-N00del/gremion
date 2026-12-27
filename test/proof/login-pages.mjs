// Every page of the sign-in theme from a real sign-in service, once asked for in English and once in German.
// Prints the visible text and judges it: no German on an English page, no raw key, no English on a German one,
// the right language on the page, German where a browser asks for a language there is no file for.
import { readFileSync, readdirSync } from 'node:fs'
import { createHmac, randomBytes } from 'node:crypto'
const BASE = 'http://localhost:8080/auth', REALM = 'verein', OUT = 'sink-out'
const rnd = () => randomBytes(18).toString('hex')
const fresh = () => ['Aa1!', rnd()].join('')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let bad = 0
const line = (ok, text) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`) }
async function admin(method, path, body) {
  const t = await (await fetch(`${BASE}/realms/master/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: process.env.KC_BOOTSTRAP_ADMIN_PASSWORD }) })).json()
  const r = await fetch(`${BASE}/admin/realms${path}`, { method, headers: { authorization: `Bearer ${t.access_token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
  if (!r.ok) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, 'ID')}: ${r.status} ${(await r.text()).slice(0, 300)}`)
  return { location: r.headers.get('location'), body: r.status === 200 ? await r.json() : null }
}
for (let i = 0; ; i++) { try { if ((await fetch(`${BASE}/realms/master`)).ok) break } catch { /* not up yet */ } if (i > 90) throw new Error('the service never answered'); await sleep(2000) }
const doc = JSON.parse(readFileSync('docker/keycloak/realm-export.base.json', 'utf8').replaceAll('__REALM_NAME__', REALM).replaceAll('__SSL_REQUIRED__', 'none').replace(/__([A-Z0-9_]+)__/g, (_, k) => (k === 'APEX_DOMAIN' ? 'verein.test' : rnd())))
doc.smtpServer = { host: 'sink', port: '2525', from: 'kc-verein@verein.test', fromDisplayName: 'Gremion' }
await admin('POST', '', doc)
console.log(`languages of the realm: ${doc.supportedLocales?.join(', ')}; default ${doc.defaultLocale}; theme ${doc.loginTheme}`)

const person = async (actions = [], more = {}) => {
  const username = `p-${randomBytes(4).toString('hex')}`, email = `${username}@verein.test`, pw = fresh()
  const { location } = await admin('POST', `/${REALM}/users`, { username, email, enabled: true, emailVerified: true, firstName: 'Ada', lastName: 'Lovelace', requiredActions: actions, ...more })
  const id = location.split('/').pop()
  await admin('PUT', `/${REALM}/users/${id}/reset-password`, { type: 'password', value: pw, temporary: false })
  if (actions.length) await admin('PUT', `/${REALM}/users/${id}`, { requiredActions: actions })
  return { username, email, pw, id }
}
const un = (s) => s.replaceAll('&amp;', '&').replaceAll('&#x3D;', '=').replaceAll('&#61;', '=').replaceAll('&quot;', '"').replace(/&#0?39;|&#x27;/g, "'").replaceAll('&nbsp;', ' ').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
function browser(language) {
  const jar = new Map()
  return async function go(url, form) {
    for (let i = 0; i < 12; i++) {
      const r = await fetch(url, { redirect: 'manual', method: form ? 'POST' : 'GET', body: form && new URLSearchParams(form), headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), 'accept-language': language } })
      for (const c of r.headers.getSetCookie()) { const [k, ...v] = c.split(';')[0].split('='); if (v.join('=') === '' || /max-age=0/i.test(c)) jar.delete(k); else jar.set(k, v.join('=')) }
      const to = r.headers.get('location')
      if (to === null) return { status: r.status, url, html: await r.text() }
      url = new URL(to, url).href; form = undefined
      if (!url.startsWith(BASE)) return { status: r.status, url, html: '', left: true }
    }
    throw new Error('too many redirects')
  }
}
const action = (p) => un(/<form[^>]*action="([^"]+)"/.exec(p.html)?.[1] ?? '')
const authorize = (more = {}) => `${BASE}/realms/${REALM}/protocol/openid-connect/auth?${new URLSearchParams({ client_id: 'gremion-ui', response_type: 'code', scope: 'openid', redirect_uri: 'http://localhost:3000/auth/callback/keycloak', state: rnd(), code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', ...more })}`
/** What a person reads or hears: the text, and the words in attributes. */
const words = (html) => {
  const body = html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
  const attrs = [...body.matchAll(/\b(?:placeholder|aria-label|title|alt)="([^"]+)"/g)].map((m) => m[1])
  const values = [...body.matchAll(/<input\b[^>]*type="submit"[^>]*>/g)].map((m) => /value="([^"]+)"/.exec(m[0])?.[1] ?? '')
  return un([body.replace(/<[^>]+>/g, ' '), ...attrs, ...values].join(' | ')).replace(/\s+/g, ' ').trim()
}
const GERMAN = /[äöüßÄÖÜ]|\b(und|oder|nicht|dein|deine|deinem|deinen|bitte|mit|ist|der|die|das|den|dem|ein|eine|einen|anmelden|anmeldung|abmelden|passwort|kennung|konto|weiter|zurück|melde|gib|neu|neues|seite|fehler|abgelaufen|einmalcode|vorname|nachname)\b/i
const ENGLISH = /\b(the|your|you|and|please|with|sign|password|account|page|continue|back|update|enter|code|expired|first name|last name|submit|try|again)\b/i
// names the pages may show in either language
const NAMES = /Deutsch|English|Gremion|Ada|Lovelace|FreeOTP|Google Authenticator|Microsoft Authenticator|p-[0-9a-f]{8}|[^\s|]+@verein\.test/g
function judge(name, language, p, expected = language) {
  const text = words(p.html), said = /<html[^>]*\blang="([^"]+)"/.exec(p.html)?.[1]
  const plain = text.replace(NAMES, ' '), wrong = (expected === 'en' ? GERMAN : ENGLISH).exec(plain)
  const raw = /\b(gremion[A-Z]\w+|\w+\.\w+\.\w+\?\?|\$\{[^}]+\})/.exec(plain)
  const ok = p.html !== '' && said?.startsWith(expected) && !wrong && !raw
  line(ok, `${name}, asked in ${language} (status ${p.status}, lang ${said})${wrong ? `: wrong language at "${plain.slice(Math.max(0, wrong.index - 30), wrong.index + 40)}"` : ''}${raw ? `: raw key ${raw[0]}` : ''}`)
  console.log(`     ${text.replace(NAMES, (n) => (/@|p-/.test(n) ? 'NAME' : n)).slice(0, 700)}`)
}
const mails = () => readdirSync(OUT).filter((f) => f.endsWith('.eml')).sort().map((f) => readFileSync(`${OUT}/${f}`, 'latin1'))
const plainMail = (m) => m.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
const mailedLink = (m) => { const t = /base64/i.test(m) ? m.split(/\r?\n\r?\n/).map((b) => Buffer.from(b, 'base64').toString('utf8')).join('\n') : ''; return un(/https?:\/\/[^\s"<>]*action-token[^\s"<>]*/.exec(t + '\n' + plainMail(m))?.[0] ?? '') }
function code(secret) {
  const h = createHmac('sha1', Buffer.from(secret, 'utf8')).update(Buffer.from(Math.floor(Date.now() / 30000).toString(16).padStart(16, '0'), 'hex')).digest()
  const o = h[19] & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0')
}
const otpUser = async (secret) => person([], { credentials: [{ type: 'otp', userLabel: 'Phone', secretData: JSON.stringify({ value: secret }), credentialData: JSON.stringify({ subType: 'totp', digits: 6, counter: 0, period: 30, algorithm: 'HmacSHA1' }) }] })

for (const l of ['en', 'de']) {
  console.log(`\n== ${l}`)
  let go = browser(l), p = await go(authorize())
  judge('sign-in', l, p)
  judge('sign-in, wrong password', l, await go(action(p), { username: 'nobody', password: 'x' }))
  go = browser(l); p = await go(authorize())
  const forgot = /<a[^>]*href="([^"]*reset-credentials[^"]*)"/.exec(p.html)?.[1]
  p = forgot ? await go(new URL(un(forgot), p.url).href) : { status: 0, html: '' }
  judge('forgotten password', l, p)
  const a = await person(), before = mails().length
  judge('forgotten password, sent', l, await go(action(p), { username: a.email }))
  for (let i = 0; i < 40 && mails().length === before; i++) await sleep(500)
  const link = mails().length > before ? mailedLink(mails().at(-1)) : ''
  if (link) {
    const g = browser(l); p = await g(link); judge('through the mailed link', l, p)
    const pw = fresh(); if (/password-new/.test(p.html)) judge('new password, the two differ', l, await g(action(p), { 'password-new': pw, 'password-confirm': fresh() }))
    judge('the same link again, elsewhere', l, await browser(l)(link.replace(/key=[^&]+/, 'key=broken')))
  } else line(false, `no mail for the link (${l})`)
  for (const [what, act] of [['set up a second factor', 'CONFIGURE_TOTP'], ['new password asked by an administrator', 'UPDATE_PASSWORD'], ['name and address', 'UPDATE_PROFILE'], ['confirm the address', 'VERIFY_EMAIL']]) {
    const u = await person([act], act === 'VERIFY_EMAIL' ? { emailVerified: false } : {}), g = browser(l)
    p = await g(action(await g(authorize())), { username: u.username, password: u.pw })
    judge(what, l, p)
    if (act === 'CONFIGURE_TOTP') {
      const manual = /<a[^>]*href="([^"]*mode=manual[^"]*)"/.exec(p.html)?.[1]
      if (manual) judge('set up a second factor, key as text', l, await g(new URL(un(manual), p.url).href))
      judge('set up a second factor, wrong code', l, await g(action(p), { totp: '000000', totpSecret: /name="totpSecret" value="([^"]+)"/.exec(p.html)?.[1] ?? '', userLabel: 'x' }))
    }
  }
  const secret = rnd(), o = await otpUser(secret), g = browser(l)
  p = await g(action(await g(authorize({ acr_values: 'loa2' }))), { username: o.username, password: o.pw })
  if (/name="otp"/.test(p.html)) {
    judge('second factor', l, p)
    p = await g(action(p), { otp: '000000' }); judge('second factor, wrong code', l, p)
    p = await g(action(p), { otp: code(secret) }); line(p.left === true, `the right code signs in (${l})`)
  } else line(false, `no page for the second factor (${l}, status ${p.status})`)
  judge('sign out', l, await g(`${BASE}/realms/${REALM}/protocol/openid-connect/logout`))
  judge('error, an address that is not allowed', l, await browser(l)(authorize({ redirect_uri: 'http://elsewhere.invalid/' })))
  go = browser(l); p = await go(authorize())
  judge('a form without its session', l, await browser(l)(action(p), { username: 'x', password: 'x' }))
}
console.log('\n== other browsers')
judge('sign-in', 'fr', await browser('fr')(authorize()), 'de')
judge('sign-in', 'en-GB,en;q=0.9', await browser('en-GB,en;q=0.9')(authorize()), 'en')
console.log(bad ? `\n${bad} case(s) failed` : '\nall cases passed'); process.exit(bad ? 1 : 0)
