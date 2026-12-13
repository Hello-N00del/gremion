import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'

// A document request for a disabled module's page is answered with this route's HTML under the module's own address
// (/content, /handover). After hydration the browser holds that address, so page.params is empty there: the module
// must come from the page data. The hydration itself (a direct load in a real browser) is covered by
// tests/e2e/module-off.spec.ts against a running system.
const h = vi.hoisted(() => ({
  state: { params: {} as Record<string, string>, data: {} as Record<string, unknown>, url: new URL('http://localhost/handover'), status: 403, error: null as unknown },
}))
vi.mock('$app/state', () => ({ page: h.state }))
vi.mock('$app/paths', () => ({ base: '', assets: '', resolve: (p: string) => p }))

import ModuleOffPage from './+page.svelte'

const text = de as Record<string, string>
const ADMIN = { session: { user: { name: 'Mia Meier', roles: ['it-admin'] } } }

function setPage(params: Record<string, string>, data: Record<string, unknown>) {
  h.state.params = params
  h.state.data = data
}

beforeEach(() => setPage({}, {}))
afterEach(cleanup)

describe('module-off page', () => {
  it('names the module from the page data when the browser address carries no route parameter', () => {
    setPage({}, { moduleOffId: 'handover', ...ADMIN })
    const { container } = render(ModuleOffPage)
    const out = container.textContent ?? ''
    expect(container.querySelector('[data-testid="module-off"] strong')?.textContent).toBe(text['common.handover'])
    // Operator-only module: the operator hint, no link to the module list.
    expect(out).toContain(text['handover.common.operatorEnabled']!)
    expect(out).not.toContain(text['module.off.adminHint']!)
    expect(out).not.toContain(text['module.off.manage']!)
  })

  it('keeps the hint and the module list link for a module an admin can switch on', () => {
    setPage({}, { moduleOffId: 'content', ...ADMIN })
    const { container } = render(ModuleOffPage)
    expect(container.querySelector('[data-testid="module-off"] strong')?.textContent).toBe(text['nav.item.content'])
    expect(container.textContent).toContain(text['module.off.adminHint']!)
    expect(container.textContent).toContain(text['module.off.manage']!)
  })

  it('reads the module from the data, not from the route parameter, when both are present', () => {
    setPage({ id: 'calendar' }, { moduleOffId: 'handover', ...ADMIN })
    const { container } = render(ModuleOffPage)
    expect(container.querySelector('[data-testid="module-off"] strong')?.textContent).toBe(text['common.handover'])
  })
})
