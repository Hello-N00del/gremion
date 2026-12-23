// The texts of the invite pages and of the unplaced card: every key in both catalogues, German addressed with "du", and
// every key the pages ask for is one the catalogues hold (the translate function answers an unknown key with the key itself).
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import de from './messages/de.json'
import en from './messages/en.json'

const SRC = resolve(process.cwd(), 'src')
const PREFIX = /^(members\.admin\.invite|invite)\./
const keysOf = (c: Record<string, string>) => Object.keys(c).filter((k) => PREFIX.test(k)).sort()

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]))
const sources = ['routes/members/invite', 'routes/members/pending', 'lib/components/members', 'lib/components/dashboard']
  .flatMap((d) => files(join(SRC, d)))
  .filter((f) => /\.(svelte|ts)$/.test(f) && !f.endsWith('.test.ts'))

describe('members.admin.invite and invite', () => {
  it('has the same keys in German and English', () => {
    expect(keysOf(de).length).toBeGreaterThan(100)
    expect(keysOf(en)).toEqual(keysOf(de))
  })

  it('addresses the person with du', () => {
    const formal = /\b(Sie|Ihnen|Ihr|Ihre|Ihren|Ihrem|Ihrer|Ihres)\b/
    expect(keysOf(de).filter((k) => formal.test((de as Record<string, string>)[k]!))).toEqual([])
  })

  it('every key the pages name exists', () => {
    const named = new Set<string>()
    for (const f of sources) for (const m of readFileSync(f, 'utf8').matchAll(/['`]((?:members\.admin\.invite|invite\.unplaced)\.[A-Za-z_.]*[A-Za-z_])['`]/g)) named.add(m[1]!)
    expect(named.size).toBeGreaterThan(60)
    expect([...named].filter((k) => !(k in de))).toEqual([])
  })

  it('every composed key has all its members: standings, bases, languages, steps, results, next steps', () => {
    const composed = [
      ...['elected', 'voting', 'non_voting'].map((v) => `standing.${v}`),
      ...['election', 'decision', 'paper'].map((v) => `basisKind.${v}`),
      ...['de', 'en'].map((v) => `language.${v}`),
      ...['created', 'resent', 'placed', 'hasAccount', 'stillOpen', 'partial'].map((v) => `result.${v}`),
      ...['repeat', 'repeatListed', 'resend', 'askThenResend'].map((v) => `next.${v}`),
      ...[
        'account.done',
        'account.present',
        'account.failed',
        'placement.done',
        'placement.present',
        'placement.none',
        'placement.failed',
        'placement.unclear',
        'placement.signIn',
        'roles.done',
        'roles.present',
        'roles.none',
        'roles.failed',
        'roles.unclear',
        'roles.notGiven',
        'roles.notReached',
        'mail.done',
        'mail.failed',
        'mail.unclear',
        'mail.held',
        'mail.none',
      ].map((v) => `step.${v}`),
    ].map((v) => `members.admin.invite.${v}`)
    expect(composed.filter((k) => !(k in de) || !(k in en))).toEqual([])
  })
})
