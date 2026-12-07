// The recorder of the format freeze (vectors/frozen-v1.json), kept out of the test so a test can hold it to its rule.
// Recording is for the first green only: a file that exists is never overwritten, so the freeze cannot be bypassed.
// To re-record on purpose after a deliberate format break, delete the file by hand and review the diff.

import { existsSync, writeFileSync } from 'node:fs'

export function recordFrozen(file: URL, now: Record<string, string>, env: string | undefined): void {
  if (env !== '1') return
  if (existsSync(file)) throw new Error('the frozen format file exists: it is never overwritten; delete it by hand to re-record a deliberate format break')
  writeFileSync(file, JSON.stringify(now, null, 2) + '\n')
}
