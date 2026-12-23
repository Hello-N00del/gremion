// The texts of the roles and offices pages: every key in both catalogues, German addressed with "du", and every key the
// pages ask for is one the catalogues hold (the translate function answers an unknown key with the key itself).
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import de from './messages/de.json'
import en from './messages/en.json'

const SRC = resolve(process.cwd(), 'src')
const PREFIX = /^members\.admin\.(roles|offices)\./
const keysOf = (c: Record<string, string>) => Object.keys(c).filter((k) => PREFIX.test(k)).sort()

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]))
const sources = ['routes/members/roles', 'routes/members/offices', 'lib/components/members']
  .flatMap((d) => files(join(SRC, d)))
  .filter((f) => /\.(svelte|ts)$/.test(f) && !f.endsWith('.test.ts'))

describe('members.admin.roles and members.admin.offices', () => {
  it('has the same keys in German and English, and texts in both', () => {
    expect(keysOf(de).length).toBeGreaterThan(60)
    expect(keysOf(en)).toEqual(keysOf(de))
    for (const k of keysOf(de)) {
      expect((de as Record<string, string>)[k]!.trim(), k).not.toBe('')
      expect((en as Record<string, string>)[k]!.trim(), k).not.toBe('')
    }
  })

  it('addresses the person with du', () => {
    const formal = /\b(Sie|Ihnen|Ihr|Ihre|Ihren|Ihrem|Ihrer|Ihres)\b/
    expect(keysOf(de).filter((k) => formal.test((de as Record<string, string>)[k]!))).toEqual([])
  })

  it('every key the pages name exists', () => {
    const named = new Set<string>()
    for (const f of sources) for (const m of readFileSync(f, 'utf8').matchAll(/['`](members\.admin\.(?:roles|offices)\.[A-Za-z_.]*[A-Za-z_])['`]/g)) named.add(m[1]!)
    expect(named.size).toBeGreaterThan(40)
    expect([...named].filter((k) => !(k in de))).toEqual([])
  })

  it('every composed key has all its members: modules, templates, how an office is filled', () => {
    const composed = [
      ...['kernel', 'board', 'calendar', 'votes', 'elections', 'content', 'files', 'messaging', 'publishing', 'handover', 'vault', 'finance', 'other'].map((m) => `members.admin.roles.module.${m}`),
      ...['empty', 'chair', 'protocol_taker', 'marketing'].map((t) => `members.admin.roles.templates.${t}`),
      'members.admin.offices.appointment',
      'members.admin.offices.election',
    ]
    expect(composed.filter((k) => !(k in de) || !(k in en))).toEqual([])
  })
})
