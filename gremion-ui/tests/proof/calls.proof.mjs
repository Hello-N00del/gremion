// TEMPORARY, never merged: group calls on the running stack, driven by real browsers (.github/workflows/proof-calls.yml).
// A and B are members of the committee room, C is not. Chromium with fake camera and microphone, one context per person.
//
// What counts as "two people in one call" is read inside each call window: two video elements whose picture moves,
// a live audio element of the other, and received media that grows. The media server's room listing alone does not
// show it, because the room name follows from the chat room whether or not the two windows see each other.
//
// Printed are check lines only: no password, no token, no message content.
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const need = (name) => {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is not set`)
  return v
}
const { chromium, request } = createRequire(join(need('PW_DIR'), 'package.json'))('playwright')

const HOST = need('APP_HOST')
const PLATFORM = need('PLATFORM_DOMAIN')
const APP = `https://${HOST}`
const SLUG = need('CUSTOMER_SLUG')
const ROOM = need('ROOM_ID')
const ROOM_NAME = need('ROOM_NAME')
const LK_KEY = need('LIVEKIT_API_KEY')
const LK_SECRET = need('LIVEKIT_API_SECRET')
const PASSWORD = readFileSync(need('PASSWORD_FILE'), 'utf8').trim()
const MEMBER = 'org.matrix.msc3401.call.member'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── wording: the button names are read from the checkout, both languages ──
const words = ['de', 'en'].map((l) => JSON.parse(readFileSync(join(need('GITHUB_WORKSPACE'), `gremion-ui/src/lib/i18n/messages/${l}.json`), 'utf8')))
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function wording(key, vars = {}) {
  const found = words.map((w) => w[key]).filter(Boolean)
  if (found.length === 0) return /(?!)/ // a version without this wording: nothing matches, the check says so
  return new RegExp(`^(${found.map((s) => esc(Object.entries(vars).reduce((t, [k, v]) => t.replaceAll(`{${k}}`, v), s))).join('|')})$`)
}

// ── checks, counted per case ──
const results = []
let current = null
function check(ok, text) {
  current.checks++
  if (!ok) current.failed++
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${text}`)
  return ok
}
const note = (text) => console.log(`       ${text}`)

/** Asks `read` again until `good` says yes or the time is over; answers the last reading and the time it took. */
async function until(read, good, ms, every = 1000) {
  const start = Date.now()
  let value
  for (;;) {
    value = await read().catch((err) => ({ error: String(err?.message ?? err).split('\n')[0] }))
    if (value?.error === undefined && good(value)) return { ok: true, value, ms: Date.now() - start }
    if (Date.now() - start >= ms) return { ok: false, value, ms: Date.now() - start }
    await sleep(every)
  }
}
/** `read` must answer nothing wrong for the whole time; answers the first wrong reading. */
async function stays(read, good, ms, every = 2000) {
  const start = Date.now()
  let samples = 0
  while (Date.now() - start < ms) {
    const value = await read()
    samples++
    if (!good(value)) return { ok: false, value, samples }
    await sleep(every)
  }
  return { ok: true, samples }
}
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`

// ── what each page and frame records for the checks ──
const PROBE = () => {
  const log = (window.__proof = { pcs: [], msgs: [] })
  window.addEventListener('message', (e) => {
    if (e.data && typeof e.data === 'object' && e.data.api && log.msgs.length < 5000) log.msgs.push(JSON.parse(JSON.stringify(e.data)))
  })
  const Native = window.RTCPeerConnection
  if (Native) {
    window.RTCPeerConnection = class extends Native {
      constructor(...args) {
        super(...args)
        log.pcs.push(this)
      }
    }
  }
}

// ── people ──
let browser
async function person(label, email) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1400, height: 900 } })
  await context.grantPermissions(['camera', 'microphone'], { origin: APP })
  await context.addInitScript(PROBE)
  const p = { label, email, context, page: null, errors: [], widgetCalls: [], polls: [] }
  context.on('page', (page) => {
    page.on('pageerror', (err) => p.errors.push(String(err.message).slice(0, 200)))
    page.on('response', async (res) => {
      if (res.url().endsWith('/api/video/running-calls') && res.status() === 200) p.polls.push(Date.now())
      if (!res.url().endsWith('/api/video/matrix-widget-action')) return
      let body = {}
      try {
        body = res.request().postDataJSON() ?? {}
      } catch {
        return
      }
      // a join is a membership with a device, sent at once (the delayed one is the leave that waits)
      const join = body.action === 'send_event' && !body.delay && typeof body.content?.device_id === 'string'
      p.widgetCalls.push({ action: body.action, type: body.type, status: res.status(), join, sentAt: res.request().timing().startTime })
    })
  })
  p.page = await context.newPage()
  return p
}

/** The product's own sign-in: its login page, then the identity provider's form. */
async function signIn(p) {
  const page = p.page
  await page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' })
  const inside = () => {
    const u = new URL(page.url())
    return u.hostname === HOST && !u.pathname.startsWith('/auth')
  }
  let idle = 0
  for (let round = 0; round < 90; round++) {
    if (inside()) break
    const password = page.locator('input[name="password"]')
    const user = page.locator('input[name="username"]')
    if (await password.isVisible().catch(() => false)) {
      if (await user.isVisible().catch(() => false)) await user.fill(p.email)
      await password.fill(PASSWORD)
      await page.locator('[type="submit"]').first().click()
      await page.waitForLoadState('domcontentloaded')
      idle = 0
    } else if (new URL(page.url()).pathname === '/auth/login' && ++idle > 5) {
      await page.locator('main button, button').first().click().catch(() => {})
      idle = 0
    }
    await sleep(1000)
  }
  if (!inside()) throw new Error(`${p.label}: the sign-in ended on ${new URL(page.url()).pathname}`)
}

const notice = (p) => p.page.locator('.call-notice')
const chip = (p) => p.page.locator('button.call-live')
const callButton = (p) => p.page.getByTitle(wording('messages.startElementCall'))
const dialog = (p) => p.page.locator('.call-chrome')
const frameOf = (p) => p.page.frames().find((f) => f.url().includes('/element-call/'))

async function openRoom(p) {
  await p.page.goto(`${APP}/messages?room=${encodeURIComponent(ROOM)}`, { waitUntil: 'domcontentloaded' })
  await p.page.locator('.room-item').filter({ hasText: ROOM_NAME }).first().waitFor({ timeout: 45_000 })
  await callButton(p).or(notice(p)).first().waitFor({ timeout: 45_000 })
}

/** After a press on a button that joins: the window is there and takes the whole page, so every tile is shown. */
async function windowUp(p) {
  await dialog(p).waitFor({ timeout: 15_000 })
  await dialog(p).getByRole('button', { name: wording('common.fullScreen') }).click()
  const frame = await until(async () => ({ there: !!frameOf(p) }), (v) => v.there, 30_000, 500)
  if (!frame.ok) throw new Error(`${p.label}: no call window frame`)
}
const hangUp = (p) => dialog(p).getByRole('button', { name: wording('common.endCall') }).click()

async function media(p) {
  const frame = frameOf(p)
  if (!frame) return { error: 'no call window' }
  return frame.evaluate(async () => {
    const shown = [...document.querySelectorAll('video')].filter((v) => v.videoWidth > 0)
    const before = shown.map((v) => v.currentTime)
    const read = async () => {
      let audioBytes = 0
      let videoFrames = 0
      let energy = 0
      for (const pc of window.__proof.pcs) {
        if (pc.connectionState === 'closed') continue
        ;(await pc.getStats()).forEach((s) => {
          if (s.type !== 'inbound-rtp') return
          if (s.kind === 'audio') {
            audioBytes += s.bytesReceived ?? 0
            energy += s.totalAudioEnergy ?? 0
          } else videoFrames += s.framesDecoded ?? 0
        })
      }
      return { audioBytes, videoFrames, energy }
    }
    const a = await read()
    await new Promise((r) => setTimeout(r, 3000))
    const b = await read()
    return {
      videos: shown.filter((v, i) => v.currentTime > before[i]).length,
      remoteAudio: [...document.querySelectorAll('audio')].filter((e) => e.srcObject?.getAudioTracks().some((t) => t.readyState === 'live')).length,
      audioGrows: b.audioBytes > a.audioBytes,
      videoGrows: b.videoFrames > a.videoFrames,
      soundHeard: b.energy > a.energy,
    }
  })
}
// remoteAudio (the window's audio elements) is printed with a reading, not required: how the window plays sound is its own matter
const together = (m) => m.videos >= 2 && m.audioGrows && m.videoGrows
const alone = (m) => m.videos <= 1 && !m.audioGrows && !m.videoGrows

async function meet(a, b) {
  const [ma, mb] = await Promise.all([a, b].map((p) => until(() => media(p), together, 60_000)))
  check(ma.ok, `${a.label}'s window shows both people with picture and sound of the other: ${JSON.stringify(ma.value)}`)
  check(mb.ok, `${b.label}'s window shows both people with picture and sound of the other: ${JSON.stringify(mb.value)}`)
  return ma.ok && mb.ok
}

// ── the media server's own account of its rooms (LiveKit RoomService, through the edge) ──
let sfuApi
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
async function roomService(method, body, room) {
  const now = Math.floor(Date.now() / 1000)
  const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ iss: LK_KEY, nbf: now - 10, exp: now + 120, video: { roomList: true, roomAdmin: true, room } })}`
  const token = `${head}.${createHmac('sha256', LK_SECRET).update(head).digest('base64url')}`
  const res = await sfuApi.post(`https://${PLATFORM}/livekit-sfu/twirp/livekit.RoomService/${method}`, { headers: { authorization: `Bearer ${token}` }, data: body })
  if (!res.ok()) throw new Error(`RoomService ${method} answered ${res.status()}`)
  return res.json()
}
/** The customer's media rooms that somebody is in, each with the identities in it. An empty room stays listed for
 *  some minutes (empty_timeout), so it is left out. */
async function sfu() {
  const rooms = (await roomService('ListRooms', {})).rooms ?? []
  const out = []
  for (const { name } of rooms) {
    if (!name.startsWith(`t.${SLUG}.`)) continue
    const identities = ((await roomService('ListParticipants', { room: name }, name)).participants ?? []).map((x) => x.identity)
    if (identities.length) out.push({ name, identities })
  }
  return out
}
const people = (rooms) => rooms.reduce((n, r) => n + r.identities.length, 0)
const identity = new RegExp(`^@[^:]+:${esc(PLATFORM)}:ECPIP$`)
async function oneRoomOfTwo(label) {
  const r = await until(sfu, (rooms) => rooms.length === 1 && rooms[0].identities.length === 2, 20_000)
  const rooms = Array.isArray(r.value) ? r.value : []
  check(r.ok, `${label}: the media server holds one room with two participants (rooms ${rooms.length}, participants ${people(rooms)})`)
  check(r.ok && new Set(rooms[0].identities).size === 2 && rooms[0].identities.every((i) => identity.test(i)), `${label}: two different identities of the form @<user>:<server>:ECPIP`)
}

/** When the membership that put this person into the call was sent, if the server accepted it. */
async function joinedAt(p) {
  const sent = () => p.widgetCalls.find((c) => c.type === MEMBER && c.join && c.status === 200)
  const r = await until(async () => ({ call: sent() }), (v) => !!v.call, 60_000, 500)
  if (!r.ok) throw new Error(`${p.label}: no accepted membership of the call window`)
  return r.value.call.sentAt
}

// ── what the product itself answers about running calls ──
async function running(p) {
  const res = await p.context.request.get(`${APP}/api/video/running-calls`)
  const status = res.status()
  const rooms = status === 200 ? ((await res.json()).rooms ?? []) : []
  const room = rooms.find((r) => r.roomId === ROOM)
  const live = (room?.members ?? []).filter((m) => m.until !== null && m.until > Date.now()).map((m) => m.sender)
  return { status, listed: !!room, live }
}
const userId = (p) => new URL(frameOf(p).url()).searchParams.get('userId')

async function seen(p) {
  return { notice: await notice(p).count(), chip: await chip(p).count() }
}
const nothing = (s) => s.notice === 0 && s.chip === 0

/** Every person on a fresh page, and no call left from the case before. */
async function reset(all) {
  for (const p of all) {
    await p.page.close()
    p.page = await p.context.newPage()
    p.widgetCalls.length = 0
    p.polls.length = 0
  }
  const quiet = await until(async () => ({ sfu: people(await sfu()), live: (await running(all[0])).live.length }), (v) => v.sfu === 0 && v.live === 0, 90_000, 2000)
  if (!quiet.ok) throw new Error(`a call of the case before is still there: ${JSON.stringify(quiet.value)}`)
}

/** A presses the call button in the room. */
async function joinByButton(p) {
  await openRoom(p)
  await callButton(p).click()
  await windowUp(p)
}
/** Somebody in the room joins the running call from the room's notice. */
async function joinByNotice(p) {
  await notice(p).getByRole('button').click({ timeout: 30_000 })
  await windowUp(p)
}

// ── what passed between the chat page and the call window ──
/** The window's first read of the call memberships: how many of others it held, or null if not seen. */
async function firstRead(p) {
  const asked = await p.page.evaluate((type) => window.__proof.msgs.find((m) => m.api === 'fromWidget' && /read_events$/.test(m.action) && m.data?.type === type)?.requestId ?? null, MEMBER)
  if (!asked) return null
  const me = userId(p)
  return frameOf(p).evaluate(
    ([id, own]) => {
      const answer = window.__proof.msgs.find((m) => m.requestId === id && m.response?.events)
      return answer ? answer.response.events.filter((e) => e.sender !== own && e.content?.device_id).length : null
    },
    [asked, me],
  )
}
const toldOfOthers = (p) =>
  frameOf(p).evaluate(
    ([type, own]) => window.__proof.msgs.filter((m) => m.api === 'toWidget' && m.action === 'send_event' && m.data?.type === type && m.data.sender !== own && m.data.content?.device_id).length,
    [MEMBER, userId(p)],
  )
const grantedState = (p) =>
  p.page.evaluate(
    (cap) => window.__proof.msgs.some((m) => m.api === 'toWidget' && m.action === 'capabilities' && (m.response?.capabilities ?? []).includes(cap)),
    `org.matrix.msc2762.receive.state_event:${MEMBER}`,
  )

// ── the cases ──
const CASES = [
  [
    '1: A and B press the call button in the same room at the same time',
    async ({ a, b }) => {
      let reads = null
      for (let attempt = 1; attempt <= 3; attempt++) {
        await reset([a, b])
        await Promise.all([openRoom(a), openRoom(b)])
        await Promise.all([callButton(a).waitFor(), callButton(b).waitFor()])
        const times = await Promise.all([a, b].map(async (p) => {
          await callButton(p).click()
          return Date.now()
        }))
        const apart = Math.abs(times[0] - times[1])
        await Promise.all([windowUp(a), windowUp(b)])
        const r = await until(async () => ({ a: await firstRead(a), b: await firstRead(b) }), (v) => v.a !== null && v.b !== null, 30_000)
        reads = r.value
        note(`attempt ${attempt}: the two presses were ${apart} ms apart; memberships of the other in each window's first read: A ${reads?.a}, B ${reads?.b}`)
        check(apart < 2000, `the two buttons were pressed within 2 s (${apart} ms)`)
        if (reads?.a === 0 || reads?.b === 0) break
      }
      const missed = reads?.a === 0 || reads?.b === 0
      check(missed, `at least one window read the room before the other had joined, so it could only learn of them later${reads?.a === 0 && reads?.b === 0 ? ' (both did)' : missed ? '' : ' -- red here means the case was not shown in three tries, not that the call failed'}`)
      await meet(a, b)
      await oneRoomOfTwo('at the same time')
      for (const [p, other, read] of [[a, b, reads?.a], [b, a, reads?.b]]) {
        check(await grantedState(p), `${p.label}: the window was granted the membership state under the name it asked for`)
        const told = await toldOfOthers(p)
        check(read > 0 || told > 0, `${p.label}: the chat page passed ${other.label}'s membership on to the window (${told} event(s))`)
        const sent = p.widgetCalls.filter((c) => c.action === 'send_event' && c.type === MEMBER)
        check(sent.length > 0 && sent.every((c) => c.status === 200), `${p.label}: the membership was accepted (statuses ${[...new Set(sent.map((c) => c.status))].join(',') || 'none'})`)
        // the window restarts its delayed leave every few seconds: the first restart is waited for
        await until(async () => p.widgetCalls.filter((c) => c.action === 'update_delayed_event').length, (n) => n > 0, 20_000)
        const restarts = p.widgetCalls.filter((c) => c.action === 'update_delayed_event')
        check(restarts.length > 0 && restarts.every((c) => c.status === 200), `${p.label}: the restarts of the delayed leave were accepted (${restarts.length}, statuses ${[...new Set(restarts.map((c) => c.status))].join(',') || 'none'})`)
      }
      await hangUp(b)
      const dropped = await until(() => media(a), alone, 20_000)
      check(dropped.ok, `B hangs up: A's window drops B (${secs(dropped.ms)}, ${JSON.stringify(dropped.value)})`)
      await hangUp(a)
    },
  ],
  [
    '2: A joins alone while B is on another page',
    async ({ a, b }) => {
      await reset([a, b])
      await b.page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' })
      await b.page.evaluate(() => (window.__stayed = true))
      check(!(await b.page.evaluate(() => document.hidden)), "B's page is visible, so it asks for running calls")
      await sleep(65_000)
      check(nothing(await seen(b)), 'before anybody calls, B sees no running call')
      await openRoom(a)
      await callButton(a).click()
      const [bar] = await Promise.all([until(async () => ((await chip(b).count()) === 1 ? { at: Date.now() } : {}), (v) => !!v.at, 90_000, 500), windowUp(a)])
      const took = bar.ok ? bar.value.at - (await joinedAt(a)) : null
      check(bar.ok && took <= 26_000, `B's top bar shows the running call within about 25 s of A's membership (${bar.ok ? secs(took) : 'it did not appear'})`)
      const label = bar.ok ? await chip(b).getAttribute('aria-label') : null
      check(!!label && wording('messages.joinCallIn', { room: ROOM_NAME }).test(label), "the top bar entry names the committee's room")
      await b.page.locator('a[href="/messages"]:visible').first().click()
      await b.page.waitForURL(/\/messages/)
      await b.page.locator('.room-item').filter({ hasText: ROOM_NAME }).first().click({ timeout: 45_000 })
      const shown = await until(() => notice(b).count(), (n) => n === 1, 25_000)
      check(shown.ok, `B's room shows the notice of the running call (${secs(shown.ms)})`)
      await chip(b).click()
      await windowUp(b)
      check(await b.page.evaluate(() => window.__stayed === true), 'B did all of this without a reload')
      await meet(a, b)
      await oneRoomOfTwo('joined from the top bar')
      await hangUp(b)
      const dropped = await until(() => media(a), alone, 20_000)
      check(dropped.ok, `B hangs up: A's window drops B (${secs(dropped.ms)})`)
      await hangUp(a)
    },
  ],
  [
    '2b: B already has the room open when A joins',
    async ({ a, b }) => {
      await reset([a, b])
      await openRoom(b)
      await sleep(5000)
      check(nothing(await seen(b)), 'before A joins, B sees no running call')
      await openRoom(a)
      // right after one of B's own asks, so that the next one is far away
      const asked = b.polls.length
      await until(async () => b.polls.length, (n) => n > asked, 30_000, 250)
      await callButton(a).click()
      const [shown] = await Promise.all([until(async () => ((await notice(b).count()) === 1 ? { at: Date.now() } : {}), (v) => !!v.at, 60_000, 250), windowUp(a)])
      const sent = await joinedAt(a)
      const between = shown.ok ? b.polls.filter((t) => t > sent && t <= shown.value.at).length : null
      check(shown.ok && shown.value.at - sent <= 10_000, `the notice appears in B's open room at once (${shown.ok ? secs(shown.value.at - sent) : 'it did not appear'} after A's membership)`)
      check(between === 0, `it came by the chat stream: B's page was not told the running calls in between (${between ?? 'no notice'})`)
      const kept = await stays(() => notice(b).count(), (n) => n === 1, 45_000)
      check(kept.ok, 'the notice stays past two further polls')
      await joinByNotice(b)
      await meet(a, b)
      await oneRoomOfTwo('joined from the notice')
    },
  ],
  [
    '3: C, who is not in the room, never sees the call',
    async ({ a, b, c }) => {
      await reset([a, b, c])
      await c.page.goto(`${APP}/messages`, { waitUntil: 'domcontentloaded' })
      check(!(await c.page.evaluate(() => document.hidden)), "C's page is visible, so it asks for running calls")
      let answered = 0
      c.page.on('response', (res) => {
        if (res.url().endsWith('/api/video/running-calls') && res.status() === 200) answered++
      })
      await joinByButton(a)
      const control = await until(() => running(a), (v) => v.listed && v.live.length === 1, 30_000)
      check(control.ok, "A's running calls hold the room with one live member (so the call is there to be seen)")
      const clean = await stays(() => seen(c), nothing, 45_000)
      check(clean.ok, 'on the chat page C sees no notice and no top bar entry for 45 s')
      const own = await running(c)
      check(own.status === 200 && !own.listed, `C's own list of running calls is answered and does not hold the room (status ${own.status})`)
      check(answered > 0, `C's page asked for running calls and was answered while the call ran (${answered} time(s))`)
      check((await c.page.locator('.room-item').filter({ hasText: ROOM_NAME }).count()) === 0, "the committee's room is not in C's list")
      await c.page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' })
      const elsewhere = await stays(() => seen(c), nothing, 30_000)
      check(elsewhere.ok, 'on the start page C sees no top bar entry for 30 s')
      await hangUp(a)
    },
  ],
  [
    '4a: A and B hang up',
    async ({ a, b }) => {
      await reset([a, b])
      await openRoom(b)
      await joinByButton(a)
      await joinByNotice(b)
      await meet(a, b)
      await hangUp(b)
      const dropped = await until(() => media(a), alone, 20_000)
      check(dropped.ok, `B leaves: A's window drops B (${secs(dropped.ms)})`)
      const back = await until(() => notice(b).count(), (n) => n === 1, 30_000)
      check(back.ok, 'A is still in the call, and B, who left, sees the notice again')
      await hangUp(a)
      const gone = await until(async () => ({ a: await seen(a), b: await seen(b), live: (await running(b)).live.length, sfu: people(await sfu()) }), (v) => nothing(v.a) && nothing(v.b) && v.live === 0 && v.sfu === 0, 30_000)
      check(gone.ok, `the last one leaves: notice, entry, live member and participant are gone within 30 s (${secs(gone.ms)}) ${gone.ok ? '' : JSON.stringify(gone.value)}`)
    },
  ],
  [
    '4b: a window is closed without hanging up',
    async ({ a, b }) => {
      await reset([a, b])
      await openRoom(b)
      await joinByButton(a)
      await joinByNotice(b)
      await meet(a, b)
      const gone = userId(b)
      await b.page.close()
      const left = await until(async () => ({ media: await media(a), live: (await running(a)).live, sfu: people(await sfu()) }), (v) => !v.media.error && alone(v.media) && !v.live.includes(gone) && v.live.length === 1 && v.sfu === 1, 30_000)
      check(left.ok, `B's tab is closed: within 30 s A's window drops B, B's membership is over and one participant is left (${secs(left.ms)}) ${left.ok ? '' : JSON.stringify({ media: left.value?.media, live: left.value?.live?.length, sfu: left.value?.sfu })}`)
      b.page = await b.context.newPage()
      await openRoom(b)
      const there = await until(() => notice(b).count(), (n) => n === 1, 30_000)
      check(there.ok, 'B, in the room but not in the call, sees that A is still there')
      await a.page.close()
      const over = async () => ({ b: await seen(b), live: (await running(b)).live.length, sfu: people(await sfu()) })
      const quiet = (v) => nothing(v.b) && v.live === 0 && v.sfu === 0
      const ended = await until(over, quiet, 30_000)
      check(ended.ok, `the last window is closed: notice, entry, live member and participant are gone within 30 s (${secs(ended.ms)}) ${ended.ok ? '' : JSON.stringify(ended.value)}`)
      const kept = await stays(over, quiet, 180_000, 10_000)
      check(kept.ok, `none of them comes back over 3 minutes (${kept.samples} readings) ${kept.ok ? '' : JSON.stringify(kept.value)}`)
      a.page = await a.context.newPage()
      await a.page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' })
      const fresh = await stays(() => seen(a), nothing, 25_000)
      check(fresh.ok, 'a freshly loaded page shows no running call')
    },
  ],
]

browser = await chromium.launch({
  channel: 'chromium',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--ignore-certificate-errors', '--autoplay-policy=no-user-gesture-required'],
})
try {
  sfuApi = await request.newContext({ ignoreHTTPSErrors: true })
  const all = {
    a: await person('A', need('EMAIL_A')),
    b: await person('B', need('EMAIL_B')),
    c: await person('C', need('EMAIL_C')),
  }
  for (const p of Object.values(all)) await signIn(p)
  console.log('signed in: A, B, C')
  for (const [name, run] of CASES) {
    current = { name, checks: 0, failed: 0 }
    results.push(current)
    console.log(`\n== case ${name}`)
    try {
      await run(all)
    } catch (err) {
      check(false, `the case stopped: ${String(err?.message ?? err).split('\n').slice(0, 3).join(' | ')}`)
      for (const p of Object.values(all)) {
        if (p.errors.length) note(`${p.label} page errors: ${p.errors.slice(-3).join(' | ')}`)
        if (!p.page.isClosed()) note(`${p.label} is on ${new URL(p.page.url()).pathname}, call window open: ${await dialog(p).count()}`)
        else p.page = await p.context.newPage()
      }
    }
  }
} finally {
  await browser.close()
}
console.log('\n== result')
for (const r of results) console.log(`${r.failed === 0 && r.checks > 0 ? 'ok  ' : 'FAIL'} case ${r.name}: ${r.checks - r.failed}/${r.checks}`)
const green = results.length === CASES.length && results.every((r) => r.failed === 0 && r.checks > 0)
console.log(green ? 'all cases passed' : 'not all cases passed')
process.exit(green ? 0 : 1)
