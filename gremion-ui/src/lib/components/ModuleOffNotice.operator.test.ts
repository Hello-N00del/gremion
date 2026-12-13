import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import ModuleOffNotice from './ModuleOffNotice.svelte'

// A module the operator switches on for a customer (the handover) cannot be switched on by an admin under
// System status: the notice must not send an admin there. Every other module keeps the old hint and link.
const text = de as Record<string, string>

afterEach(cleanup)

describe('ModuleOffNotice: operator-enabled modules', () => {
  it('tells an it-admin the operator switches the handover on, and offers no link to the module list', () => {
    render(ModuleOffNotice, { moduleId: 'handover', isItAdmin: true })
    expect(screen.getByText(text['handover.common.operatorEnabled']!)).toBeTruthy()
    expect(screen.queryByText(text['module.off.adminHint']!)).toBeNull()
    expect(screen.queryByRole('link', { name: text['module.off.manage']! })).toBeNull()
  })

  it('a member gets no admin hint for it either way', () => {
    render(ModuleOffNotice, { moduleId: 'handover', isItAdmin: false })
    expect(screen.queryByText(text['handover.common.operatorEnabled']!)).toBeNull()
    expect(screen.queryByText(text['module.off.adminHint']!)).toBeNull()
  })

  it('another module keeps the hint and the link to the module list', () => {
    render(ModuleOffNotice, { moduleId: 'calendar', isItAdmin: true })
    expect(screen.getByText(text['module.off.adminHint']!)).toBeTruthy()
    expect(screen.getByRole('link', { name: text['module.off.manage']! })).toBeTruthy()
    expect(screen.queryByText(text['handover.common.operatorEnabled']!)).toBeNull()
  })
})

describe('ModuleOffNotice: the files area name', () => {
  it('names the switched-off files module by the area name the rail shows', () => {
    const { container } = render(ModuleOffNotice, { moduleId: 'files', isItAdmin: false })
    expect(container.querySelector('strong')?.textContent).toBe(text['nav.item.documents'])
  })
})
