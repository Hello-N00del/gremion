// The collection a PROPFIND asked about answers with its own entry first; it must never reach the
// listing, whatever the name holds. Nextcloud writes lower-case hex and keeps only a few marks,
// unlike encodeURIComponent, and may store a name composed or decomposed.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { WebdavClient } from '../src/nextcloud/webdav-client.ts'

const USER = '/remote.php/dav/files/u-1/'

function client(): WebdavClient {
  return new WebdavClient({ baseUrl: 'http://nc.test', adminUser: 'admin', adminPassword: 'pw' })
}

function davEncode(s: string): string {
  return Array.from(new TextEncoder().encode(s))
    .map((b) => {
      const ch = String.fromCharCode(b)
      return /[A-Za-z0-9_\-.~()]/.test(ch) ? ch : '%' + b.toString(16).padStart(2, '0')
    })
    .join('')
}

function answer(hrefs: string[]): string {
  return (
    '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">' +
    hrefs
      .map((h) => `<d:response><d:href>${h}</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>`)
      .join('') +
    '</d:multistatus>'
  )
}

function nextcloudAnswers(xml: string): void {
  vi.stubGlobal('fetch', (async () => new Response(xml, { status: 207 })) as unknown as typeof fetch)
}

const requestFor = (rel: string) => USER + rel.split('/').map(encodeURIComponent).join('/')

afterEach(() => {
  vi.unstubAllGlobals()
})

const NAMES = ['Ordner 2026-11', '[Archiv] Ordner', 'Übersicht Süd', 'Plan #1', 'Fragen?', "It's *done*!"]

describe('WebdavClient.propfind skips the collection itself', () => {
  for (const name of NAMES) {
    it(`does not list '${name}' inside itself (trailing slash on the request, web root on the answer)`, async () => {
      nextcloudAnswers(answer(['/cloud' + USER + davEncode(name) + '/', '/cloud' + USER + davEncode(name) + '/a.txt']))
      const entries = await client().propfind(requestFor(name) + '/', 'tok')
      expect(entries.map((e) => e.displayName)).toEqual(['a.txt'])
    })
  }

  it('matches a name stored decomposed against the composed one the request carries', async () => {
    nextcloudAnswers(answer([USER + davEncode('Mu\u0308ller') + '/', USER + davEncode('Mu\u0308ller') + '/a.txt']))
    const entries = await client().propfind(requestFor('M\u00fcller'), 'tok')
    expect(entries.map((e) => e.displayName)).toEqual(['a.txt'])
  })

  it('keeps a child whose own path repeats the DAV prefix of its parent', async () => {
    nextcloudAnswers(answer([USER + 'a/', USER + 'a/remote.php/dav/files/u-1/a']))
    const entries = await client().propfind(requestFor('a'), 'tok')
    expect(entries).toHaveLength(1)
  })

  it('keeps a child with the same name as its parent', async () => {
    nextcloudAnswers(answer([USER + 'Ordner/', USER + 'Ordner/Ordner/']))
    const entries = await client().propfind(requestFor('Ordner'), 'tok')
    expect(entries).toHaveLength(1)
  })
})
