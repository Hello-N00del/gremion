import { describe, it, expect, vi } from 'vitest'
import { NextcloudClient } from './nextcloud-client'
import { isOwnHref } from './dav-own-href'

/** Percent-encodes the way Nextcloud's WebDAV layer writes hrefs: lower-case hex, only a few marks kept. */
function davEncode(rel: string): string {
  return rel
    .split('/')
    .map((seg) =>
      Array.from(new TextEncoder().encode(seg))
        .map((b) => {
          const ch = String.fromCharCode(b)
          return /[A-Za-z0-9_\-.~()]/.test(ch) ? ch : '%' + b.toString(16).padStart(2, '0')
        })
        .join(''),
    )
    .join('/')
}

const USER = '/remote.php/dav/files/u-1/'

function multistatus(hrefs: Array<{ href: string; collection: boolean }>): string {
  return (
    '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">' +
    hrefs
      .map(
        (h) =>
          `<d:response><d:href>${h.href}</d:href><d:propstat><d:prop><d:resourcetype>${h.collection ? '<d:collection/>' : ''}</d:resourcetype></d:prop></d:propstat></d:response>`,
      )
      .join('') +
    '</d:multistatus>'
  )
}

function clientAnswering(xml: string) {
  vi.stubGlobal('fetch', (async () => new Response(xml, { status: 207 })) as unknown as typeof fetch)
  return new NextcloudClient('http://nc', 'admin', 'pw')
}

// What the files route sends: each segment through encodeURIComponent (upper-case hex, `!'*` kept).
const routePath = (rel: string) => USER + rel.split('/').map(encodeURIComponent).join('/')

const FOLDER_NAMES = [
  'Ordner 2026-11',
  '[Archiv] Ordner',
  'Übersicht Süd',
  'Plan #1',
  'Fragen?',
  "It's *done*!",
  'a+b&c=d',
  '100% sicher',
  'Gremium/Unterordner [alt]',
]

describe('NextcloudClient.propfind skips the collection itself', () => {
  for (const name of FOLDER_NAMES) {
    it(`does not list '${name}' inside itself, and still lists its child`, async () => {
      const child = 'Protokoll.pdf'
      const xml = multistatus([
        { href: USER + davEncode(name) + '/', collection: true },
        { href: USER + davEncode(name) + '/' + davEncode(child), collection: false },
      ])
      const entries = await clientAnswering(xml).propfind(routePath(name), 'u-1')
      expect(entries.map((e) => e.displayName)).toEqual([child])
    })

    it(`also skips it when the request path has a trailing slash and the answer is behind a web root ('${name}')`, async () => {
      const xml = multistatus([
        { href: '/cloud' + USER + davEncode(name), collection: true },
        { href: '/cloud' + USER + davEncode(name) + '/x.txt', collection: false },
      ])
      const entries = await clientAnswering(xml).propfind(routePath(name) + '/', 'u-1')
      expect(entries.map((e) => e.displayName)).toEqual(['x.txt'])
    })
  }

  it('matches a name stored decomposed (a + combining diaeresis) against the composed one the path carries', async () => {
    const composed = 'M\u00fcller'
    const decomposed = 'Mu\u0308ller'
    const xml = multistatus([
      { href: USER + davEncode(decomposed) + '/', collection: true },
      { href: USER + davEncode(decomposed) + '/a.txt', collection: false },
    ])
    const entries = await clientAnswering(xml).propfind(routePath(composed), 'u-1')
    expect(entries.map((e) => e.displayName)).toEqual(['a.txt'])
  })

  it('keeps a child that has the same name as its parent, and a sibling that only shares the prefix', async () => {
    const xml = multistatus([
      { href: USER + 'Ordner/', collection: true },
      { href: USER + 'Ordner/Ordner/', collection: true },
      { href: USER + 'Ordner/Ordner2/', collection: true },
    ])
    const entries = await clientAnswering(xml).propfind(routePath('Ordner'), 'u-1')
    expect(entries.map((e) => e.displayName)).toEqual(['Ordner', 'Ordner2'])
  })

  it('keeps a child whose own path repeats the DAV prefix of its parent', async () => {
    const xml = multistatus([
      { href: USER + 'a/', collection: true },
      { href: USER + 'a/remote.php/dav/files/u-1/a', collection: false },
    ])
    const entries = await clientAnswering(xml).propfind(routePath('a'), 'u-1')
    expect(entries).toHaveLength(1)
  })

  it('the root folder is skipped as before', async () => {
    const xml = multistatus([
      { href: USER, collection: true },
      { href: USER + 'a.txt', collection: false },
    ])
    const entries = await clientAnswering(xml).propfind(USER, 'u-1')
    expect(entries.map((e) => e.displayName)).toEqual(['a.txt'])
  })
})

describe('isOwnHref', () => {
  it('compares decoded, normalised paths; a malformed escape compares as itself', () => {
    expect(isOwnHref(USER + '%5btest%5d/', routePath('[Test]'.toLowerCase()))).toBe(true)
    expect(isOwnHref(USER + 'a%zz/', USER + 'a%zz')).toBe(true)
    expect(isOwnHref(USER + 'b/', USER + 'a')).toBe(false)
  })
})

describe('NextcloudClient.propfind of depth 0', () => {
  it.each([
    ['a file', 'README', false],
    ['a folder', 'Sitzung 12.03', true],
  ])('answers with the entry that was asked about: %s', async (_what, name, collection) => {
    const xml = multistatus([{ href: USER + davEncode(name) + (collection ? '/' : ''), collection }])

    const entries = await clientAnswering(xml).propfind(routePath(name), 'u-1', '0')

    expect(entries.map((e) => e.isCollection)).toEqual([collection])
  })
})
