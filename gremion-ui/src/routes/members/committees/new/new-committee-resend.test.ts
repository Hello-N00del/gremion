// After an unknown outcome the answer names the committee it began. The form sends that id back, so that the next submit completes that committee
// instead of creating a second one, and it keeps the id when a later answer no longer names it.
import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/svelte'

const h = vi.hoisted(() => ({ submit: null as null | ((input?: unknown) => unknown) }))
vi.mock('$app/forms', () => ({
  enhance: (_form: HTMLFormElement, submit: (input?: unknown) => unknown) => {
    h.submit = submit
    return { destroy() {} }
  },
}))

import Page from './+page.svelte'

const ID = '00000000-0000-7000-8000-000000000001'
const data = { kinds: [{ key: 'committee', label: 'Gremium', canBeRoot: true, allowedParentKinds: [] }], kindLabels: [], parents: [] }
const mount = (form: unknown) => render(Page, { props: { data, form } as never })
const hidden = () => document.querySelector<HTMLInputElement>('input[type="hidden"][name="committeeId"]')

describe('new committee: completing after an unknown outcome', () => {
  it('sends no id on a first submit', () => {
    mount(null)
    expect(hidden()).toBeNull()
  })

  it('sends the id the answer named', () => {
    mount({ error: 'Unklar', outcomeUnknown: true, committeeId: ID })
    expect(hidden()?.value).toBe(ID)
  })

  it('keeps the id when a later answer does not name it', async () => {
    const view = mount(null)
    const done = h.submit!() as (r: unknown) => Promise<void>
    await done({ result: { type: 'failure', data: { error: 'Unklar', committeeId: ID } }, update: async () => {} })
    await view.rerender({ data, form: { error: 'Die Mitgliederverwaltung antwortet gerade nicht.' } } as never)
    expect(hidden()?.value).toBe(ID)
  })
})
