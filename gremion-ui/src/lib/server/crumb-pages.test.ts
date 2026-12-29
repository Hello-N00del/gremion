// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { PAGE_ACCESS, Role } from '$lib/auth'
import { openableAncestors, type CrumbPagesInput } from './crumb-pages'

const UUID = '0b0f6c1e-6d0a-4f0e-9a43-0f7f6f1f2a10'
const MEMBER = [Role.Member, Role.Guest]

const open = (input: Partial<CrumbPagesInput> & Pick<CrumbPagesInput, 'routeId' | 'pathname'>) =>
  openableAncestors({ roles: MEMBER, pageAccess: PAGE_ACCESS, isOff: async () => false, ...input })

describe('openableAncestors: the pages above the current one that the path may lead to', () => {
  it('names the members page above a committee, and not the folder between them that is no page', async () => {
    expect(await open({ routeId: '/members/committees/[id]', pathname: `/members/committees/${UUID}` })).toEqual([
      '/members',
    ])
  })

  it('leaves out a folder without a page and keeps the pages around it', async () => {
    expect(
      await open({ routeId: '/handover/events/[id]/signatories', pathname: `/handover/events/${UUID}/signatories` }),
    ).toEqual(['/handover', `/handover/events/${UUID}`])
  })

  it('names every folder above a file folder, with the escapes of the path', async () => {
    expect(await open({ routeId: '/files/[...path]', pathname: '/files/Sitzungen%202026/%5bAlt%5d/Mai' })).toEqual([
      '/files',
      '/files/Sitzungen%202026',
      '/files/Sitzungen%202026/%5bAlt%5d',
    ])
  })

  it('does not take a folder of another route for the group folders', async () => {
    expect(await open({ routeId: '/files/groups/[group]', pathname: '/files/groups/finanzen' })).toEqual(['/files'])
  })

  it('names the settings above a section', async () => {
    expect(await open({ routeId: '/settings/[section]', pathname: '/settings/profil' })).toEqual(['/settings'])
  })

  it('leaves out a page this person may not open', async () => {
    const lists = { routeId: '/newsletter/lists/[id]', pathname: `/newsletter/lists/${UUID}` }
    expect(await open(lists)).toEqual([])
    expect(await open({ ...lists, roles: [Role.Finance, Role.Guest] })).toEqual(['/newsletter', '/newsletter/lists'])
  })

  it('leaves out the pages of a module that is off', async () => {
    expect(
      await open({
        routeId: '/content/lists/[id]',
        pathname: `/content/lists/${UUID}`,
        isOff: async (address) => address.startsWith('/content'),
      }),
    ).toEqual([])
  })

  it('names nothing for a path that matches no route', async () => {
    expect(await open({ routeId: null, pathname: '/members/nowhere' })).toEqual([])
    expect(await open({ routeId: undefined, pathname: '/' })).toEqual([])
  })
})
