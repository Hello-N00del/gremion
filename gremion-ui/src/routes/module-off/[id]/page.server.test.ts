import { describe, expect, it } from 'vitest'
import { load } from './+page.server'

// The notice is answered in place of a disabled module's own page, under that page's address (/content, /handover).
// The browser cannot read the module from such an address, so the server load hands it to the page as data.
describe('module-off page load', () => {
  it('returns the module of the route as data', async () => {
    const data = await load({ params: { id: 'handover' } } as never)
    expect(data).toEqual({ moduleOffId: 'handover' })
  })

  it('returns an empty id when the route carries none', async () => {
    const data = await load({ params: {} } as never)
    expect(data).toEqual({ moduleOffId: '' })
  })
})
