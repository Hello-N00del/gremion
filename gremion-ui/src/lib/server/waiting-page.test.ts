import { describe, expect, it } from 'vitest'
import { waitingResponse } from './waiting-page'

describe('German waiting page', () => {
  it('booting: a 503 HTML page in German that reloads itself and keeps Retry-After', async () => {
    const res = waitingResponse('booting')
    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('5')
    expect(res.headers.get('Content-Type')).toMatch(/^text\/html/)
    const html = await res.text()
    expect(html).toContain('<html lang="de">')
    expect(html).toContain('Die Anwendung startet gerade')
    expect(html).toMatch(/<meta http-equiv="refresh" content="5">/)
    expect(html).not.toContain('Service Unavailable')
  })

  it('tenant: names the tenant case, no English, no em dash', async () => {
    const html = await waitingResponse('tenant').text()
    expect(html).toContain('Dein Bereich wird vorbereitet')
    expect(html).not.toContain('Service Unavailable')
    expect(html).not.toContain('—')
    expect(html).toMatch(/<meta http-equiv="refresh" content="5">/)
  })

  // A tenant that failed its migration does not heal by waiting. A page that reloads itself every
  // few seconds (and starts a retry each time) would promise "a few seconds" forever, so the failed
  // case is honest German copy, no self-reload and a long Retry-After.
  it('tenant-failed: says so, does not reload itself, asks machine callers to wait longer', async () => {
    const res = waitingResponse('tenant-failed')
    expect(res.status).toBe(503)
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(60)
    const html = await res.text()
    expect(html).toContain('<html lang="de">')
    expect(html).toContain('Dein Bereich ist gerade nicht verfügbar')
    expect(html).not.toContain('http-equiv="refresh"')
    expect(html).not.toContain('wenige Sekunden')
    expect(html).not.toContain('von selbst neu')
    expect(html).not.toContain('Service Unavailable')
    expect(html).not.toContain('—')
  })
})

// fu22-english-complete: the page a person meets while the app starts is an error page too. It follows the
// person's locale from what a request carries before any tenant or database is reachable: the
// gremion.locale cookie, then Accept-Language, else German. <html lang> names the page's language.
describe('English waiting page', () => {
  const asRequest = (headers: Record<string, string>) => new Request('https://pilot.test/', { headers })

  it('an English cookie: the page is English and says so in <html lang>', async () => {
    const html = await waitingResponse('booting', asRequest({ cookie: 'gremion.locale=en' })).text()
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('The application is starting')
    expect(html).not.toContain('Die Anwendung')
    expect(html).toMatch(/<meta http-equiv="refresh" content="5">/)
  })

  it('Accept-Language en-US without a cookie: English', async () => {
    const html = await waitingResponse('tenant', asRequest({ 'accept-language': 'en-US,en;q=0.9' })).text()
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('Your workspace is being prepared')
  })

  it('the cookie outranks Accept-Language, as everywhere else', async () => {
    const html = await waitingResponse('tenant', asRequest({ cookie: 'gremion.locale=de', 'accept-language': 'en-US' })).text()
    expect(html).toContain('<html lang="de">')
  })

  it('tenant-failed in English: no self-reload, no German', async () => {
    const res = waitingResponse('tenant-failed', asRequest({ cookie: 'gremion.locale=en' }))
    const html = await res.text()
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('Your workspace is currently unavailable')
    expect(html).not.toContain('http-equiv="refresh"')
    expect(html).not.toContain('Bereich')
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(60)
  })

  it('no request, or an unknown locale: German, as before', async () => {
    expect(await waitingResponse('booting').text()).toContain('<html lang="de">')
    expect(await waitingResponse('booting', asRequest({ cookie: 'gremion.locale=xx' })).text()).toContain('<html lang="de">')
  })
})
