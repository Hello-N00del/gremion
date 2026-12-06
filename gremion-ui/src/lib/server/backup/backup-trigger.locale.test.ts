// @vitest-environment node
//
// fu22-english-complete: a backup run's failure is written once, by the request that started it, and read by
// whoever opens the backup page later. The stored text is the writer's language; the reader gets the failure
// in theirs, from the code the record carries.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inLocale } from '$lib/i18n/in-locale.testkit'
import { decideOutcome, getBackupStatus, type BackupRunRecord } from './backup-trigger'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gf-bt-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const ID = '0b7c6f1e-4a8e-4c51-9f3a-2d1e8c7b6a50'
function store(rec: Partial<BackupRunRecord>): void {
  const full: BackupRunRecord = { id: ID, state: 'failed', requestedBy: null, startedAt: '2026-12-01T10:00:00.000Z', ...rec }
  writeFileSync(join(dir, `run-${ID}.json`), JSON.stringify(full))
}
const errorOf = (locale: 'de' | 'en') => inLocale(locale, () => getBackupStatus({ runsDir: dir }).run?.error)

describe('a stored backup failure', () => {
  it('is read in the language of the reader, not of the person who started the run', async () => {
    // written by a request in English
    const written = await inLocale('en', () => decideOutcome({ exitCode: 3, timedOut: false, result: null } as never, '2026-12-01T10:05:00.000Z'))
    expect(written.errorCode).toBe('failedExit')
    store({ exitCode: written.exitCode, error: written.error, errorCode: written.errorCode })
    const de = await errorOf('de')
    const en = await errorOf('en')
    expect(de).toMatch(/3/)
    expect(de).toMatch(/fehlgeschlagen/i)
    expect(en).toMatch(/3/)
    expect(en).not.toMatch(/fehlgeschlagen|Sicherung/i)
    expect(de).not.toBe(en)
  })

  it('keeps the text of an older record that carries no code', async () => {
    store({ exitCode: 1, error: 'Altes Protokoll' })
    expect(await errorOf('en')).toBe('Altes Protokoll')
  })

  it('names every kind of failure in both languages', async () => {
    for (const errorCode of ['timedOut', 'noExitLine', 'failedExit', 'stampNotSaved', 'interrupted'] as const) {
      store({ exitCode: 2, error: 'stored', errorCode })
      const de = await errorOf('de')
      const en = await errorOf('en')
      expect(de, errorCode).not.toBe('stored')
      expect(en, errorCode).not.toBe(de)
    }
  })
})
