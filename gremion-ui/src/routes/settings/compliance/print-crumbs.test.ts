// @vitest-environment node
//
// The two print views sit under settings/compliance, an old name of the data protection section. Their top bar
// path says "Datenschutz", so that name leads to the section itself.
import { describe, expect, it, vi } from 'vitest'

vi.mock('$lib/server/loeschkonzept', () => ({ generateLoeschkonzept: () => 'document' }))
vi.mock('$lib/server/verarbeitungsverzeichnis', () => ({ generateVerarbeitungsverzeichnis: () => 'document' }))

import { load as loeschkonzept } from './print/+page.server'
import { load as verzeichnis } from './verzeichnis-print/+page.server'

const event = { parent: async () => ({ isITAdmin: true, config: {} }) }

describe('the print views name where "Datenschutz" leads', () => {
  it.each([
    ['print', loeschkonzept],
    ['verzeichnis-print', verzeichnis],
  ])('%s', async (_name, load) => {
    const data = await (load as unknown as (e: typeof event) => Promise<{ crumbLinks: Record<string, string> }>)(event)
    expect(data.crumbLinks).toEqual({ '/settings/compliance': '/settings/datenschutz' })
  })
})
