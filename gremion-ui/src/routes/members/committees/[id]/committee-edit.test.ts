// "Edit committee": rename a committee and move it under another one. The page sends only what was changed, offers a move only where the loader hands it
// choices, and says after a rename what does not follow the new name. Keyboard and phone guarantees are asserted here, where CI runs them.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/svelte'

const nav = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => nav)

import Page from './+page.svelte'

type Call = { url: string; method: string; body: unknown }
let calls: Call[] = []
let answer: { status: number; body: unknown }
const gone = vi.fn()

const UNIT = '00000000-0000-7000-8000-000000000001'
const PARENTS = [
  { id: 'top', name: 'Studierendenrat' },
  { id: 'fin', name: 'Finanzreferat' },
]
const MATRIX = { subsystem: 'matrix', status: 'ok', last_error: null, made: true }
const folder = (status: string) => ({ subsystem: 'nextcloud', status, last_error: null, made: true })

const appData = (over: Record<string, unknown> = {}) => ({
  committee: { id: UNIT, name: 'Vorstand', description: null, kind: 'council', kind_label: null, parent_id: null },
  members: [], roles: [], history: [], resources: [], user: { id: 'admin', roles: [] }, isAdmin: true, ...over,
})
const kernelData = (over: Record<string, unknown> = {}) =>
  appData({
    committee: { id: UNIT, name: 'Vorstand', description: null, kind: 'council', kind_label: null, parent_id: 'top' },
    isAdmin: false, roster: 'kernel', rights: { editRoster: false, editRoles: false, editStructure: true }, moveParents: PARENTS, ...over,
  })
const mount = (data: unknown) => render(Page, { props: { data: data as never, navigate: gone } })

const opener = () => screen.queryByRole('button', { name: 'Gremium bearbeiten' })
const open = async () => fireEvent.click(screen.getByRole('button', { name: 'Gremium bearbeiten' }))
const dialog = () => screen.getByRole('dialog')
const nameField = () => within(dialog()).getByLabelText('Name') as HTMLInputElement
const parentField = () => within(dialog()).queryByLabelText('Übergeordnete Einheit') as HTMLSelectElement | null
const save = () => within(dialog()).getByRole('button', { name: 'Speichern' }) as HTMLButtonElement
const rename = (value: string) => fireEvent.input(nameField(), { target: { value } })
const moveTo = (value: string) => fireEvent.change(parentField()!, { target: { value } })
const submit = () => fireEvent.submit(nameField().closest('form')!)
const patches = () => calls.filter((c) => c.method === 'PATCH')
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
const said = () => screen.queryAllByRole('status').map((e) => e.textContent?.replace(/\s+/g, ' ').trim())

const SAVED = 'Die Änderung ist gespeichert.'
const ROOM = 'Der Chatraum behält seinen Namen.'
const LATER = 'Der Ordner behält vorerst den alten Namen. Es wird erneut versucht.'
const NEVER = 'Der Ordner kann diesen Namen nicht tragen und behält den alten.'

beforeEach(() => {
  calls = []
  answer = { status: 200, body: { success: true, data: {} } }
  nav.invalidateAll.mockClear()
  gone.mockClear()
  sessionStorage.clear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null })
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('who is offered to edit the committee', () => {
  it('in the app: a council admin, nobody else', () => {
    mount(appData())
    expect(opener()).toBeTruthy()
    cleanup()
    mount(appData({ isAdmin: false }))
    expect(opener()).toBeNull()
  })

  it('on the kernel roster: the right to manage the structure here, the old role alone is not enough', () => {
    mount(kernelData())
    expect(opener()).toBeTruthy()
    // a holder of the right without the admin role is not offered to delete
    expect(screen.queryByRole('button', { name: 'Gremium löschen' })).toBeNull()
    cleanup()
    mount(kernelData({ isAdmin: true, rights: { editRoster: true, editRoles: true, editStructure: false } }))
    expect(opener()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Gremium löschen' })).toBeTruthy()
    cleanup()
    mount(kernelData({ isAdmin: true, rights: undefined }))
    expect(opener()).toBeNull()
  })
})

describe('rename', () => {
  it('starts from the name it has, sends only the trimmed new one, says so and reloads', async () => {
    mount(appData())
    await open()
    expect(nameField().value).toBe('Vorstand')
    expect(parentField()).toBeNull()
    await rename('  Präsidium ')
    await fireEvent.click(save())
    await closed()
    expect(patches()).toEqual([{ url: `/api/governance/committees/${UNIT}`, method: 'PATCH', body: { name: 'Präsidium' } }])
    expect(said()).toContain(SAVED)
    expect(nav.invalidateAll).toHaveBeenCalled()
  })

  it('has nothing to save for an unchanged or a blank name', async () => {
    mount(kernelData())
    await open()
    expect(save().disabled).toBe(true)
    for (const value of ['Vorstand ', '', '   ']) {
      await rename(value)
      expect(save().disabled, JSON.stringify(value)).toBe(true)
      await submit()
    }
    await moveTo('top')
    expect(save().disabled).toBe(true)
    await submit()
    expect(patches()).toEqual([])
  })

  it('cancel closes and forgets what was typed', async () => {
    mount(appData())
    await open()
    await rename('Präsidium')
    await fireEvent.click(within(dialog()).getByRole('button', { name: 'Abbrechen' }))
    await closed()
    await open()
    expect(nameField().value).toBe('Vorstand')
    expect(patches()).toEqual([])
  })
})

describe('move', () => {
  it('offers the choices with the parent it has chosen, and sends only the new parent', async () => {
    mount(kernelData())
    await open()
    expect(Array.from(parentField()!.options).map((o) => [o.value, o.textContent?.trim()])).toEqual([['top', 'Studierendenrat'], ['fin', 'Finanzreferat']])
    expect(parentField()!.value).toBe('top')
    await moveTo('fin')
    await fireEvent.click(save())
    await closed()
    expect(patches().map((c) => c.body)).toEqual([{ parentId: 'fin' }])
  })

  it('sends both when both were changed', async () => {
    mount(kernelData())
    await open()
    await rename('Präsidium')
    await moveTo('fin')
    await fireEvent.click(save())
    await closed()
    expect(patches().map((c) => c.body)).toEqual([{ name: 'Präsidium', parentId: 'fin' }])
  })

  it('shows no choice where the loader hands none, or only the parent it has', async () => {
    for (const moveParents of [undefined, [PARENTS[0]]]) {
      mount(kernelData({ moveParents }))
      await open()
      expect(parentField()).toBeNull()
      cleanup()
    }
  })
})

describe('a save that was refused', () => {
  it.each([
    ['org_unit_cycle', 'Eine Einheit kann nicht unter sich selbst oder unter eine ihrer Untereinheiten.'],
    ['parent_other_body', 'Verschieben geht nur innerhalb derselben obersten Einheit.'],
    ['parent_root_not_supported', 'Diese Einheit kann nicht zu einer obersten Einheit werden.'],
  ])('%s is said with its own sentence, and what was typed stays', async (code, text) => {
    answer = { status: 409, body: { success: false, code, error: code } }
    mount(kernelData())
    await open()
    await moveTo('fin')
    await fireEvent.click(save())
    expect((await within(dialog()).findByRole('alert')).textContent).toBe(text)
    expect(parentField()!.value).toBe('fin')
    expect(said()).not.toContain(SAVED)
    expect(nav.invalidateAll).not.toHaveBeenCalled()
  })

  it('a missing fresh login leaves for the second factor and comes back to the same values, sending nothing by itself', async () => {
    answer = { status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } }
    mount(kernelData())
    await open()
    await rename('Präsidium')
    await moveTo('fin')
    await fireEvent.click(save())
    await waitFor(() => expect(gone).toHaveBeenCalledWith(`/auth/step-up?returnTo=${encodeURIComponent(`/members/committees/${UNIT}`)}`))
    cleanup()
    calls = []
    gone.mockClear()

    mount(kernelData())
    await waitFor(() => expect(nameField().value).toBe('Präsidium'))
    expect(parentField()!.value).toBe('fin')
    expect(calls).toEqual([])
    // still no second factor: said, and the page does not go a second time by itself
    await fireEvent.click(save())
    expect((await within(dialog()).findByRole('alert')).textContent).toBe('Die Bestätigung mit dem zweiten Faktor ist nicht angekommen. Es wurde nichts geändert.')
    expect(gone).not.toHaveBeenCalled()
  })

  it('only what was changed waits out the second factor: a name or a place that somebody else set in the meantime stays', async () => {
    const elsewhere = (over: object) => kernelData({ committee: { id: UNIT, name: 'Vorstand', description: null, kind: 'council', kind_label: null, parent_id: 'top', ...over } })
    const refused = { status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } }
    const done = { status: 200, body: { success: true, data: {} } }

    answer = refused
    mount(kernelData())
    await open()
    await moveTo('fin')
    await fireEvent.click(save())
    await waitFor(() => expect(gone).toHaveBeenCalled())
    cleanup()
    calls = []
    answer = done
    mount(elsewhere({ name: 'Leitung' }))
    await waitFor(() => expect(parentField()!.value).toBe('fin'))
    expect(nameField().value).toBe('Leitung')
    await fireEvent.click(save())
    await closed()
    expect(patches().map((c) => c.body)).toEqual([{ parentId: 'fin' }])
    cleanup()

    calls = []
    gone.mockClear()
    answer = refused
    mount(kernelData())
    await open()
    await rename('Präsidium')
    await fireEvent.click(save())
    await waitFor(() => expect(gone).toHaveBeenCalled())
    cleanup()
    calls = []
    answer = done
    mount(elsewhere({ parent_id: 'fin' }))
    await waitFor(() => expect(nameField().value).toBe('Präsidium'))
    expect(parentField()!.value).toBe('fin')
    await fireEvent.click(save())
    await closed()
    expect(patches().map((c) => c.body)).toEqual([{ name: 'Präsidium' }])
  })

  it('a sign-in group that could not move along is said after the save', async () => {
    answer = { status: 200, body: { success: true, data: {}, warnings: [{ code: 'group_move_failed', detail: 'membership' }] } }
    mount(kernelData())
    await open()
    await moveTo('fin')
    await fireEvent.click(save())
    await closed()
    expect(said()).toEqual([SAVED, 'Gespeichert, aber die Anmeldegruppe wurde nicht mit verschoben. Die IT-Administration sollte nachsehen.'])
  })
})

describe('what does not follow a new name', () => {
  async function renameTo(data: unknown, name = 'Präsidium') {
    mount(data)
    await open()
    await rename(name)
    await fireEvent.click(save())
    await closed()
  }
  const roomLink = () => screen.queryByRole('link', { name: 'In der Raumverwaltung umbenennen' })

  it('the chat room, with the way to room management for a council admin', async () => {
    await renameTo(appData({ resources: [MATRIX] }))
    expect(said().some((s) => s?.startsWith(ROOM))).toBe(true)
    expect(roomLink()?.getAttribute('href')).toBe('/messages/manage')
  })

  it('the chat room without a link for a person room management does not admit', async () => {
    await renameTo(kernelData({ resources: [MATRIX] }))
    expect(said()).toContain(ROOM)
    expect(roomLink()).toBeNull()
  })

  it('nothing about a room where the committee has none, or after a move alone', async () => {
    await renameTo(appData())
    expect(said()).toEqual([SAVED])
    cleanup()
    // the room is asked for and not there yet: it will take the new name
    await renameTo(appData({ resources: [{ ...MATRIX, status: 'pending', made: false }] }))
    expect(said()).toEqual([SAVED])
    cleanup()
    mount(kernelData({ resources: [MATRIX, folder('failed')] }))
    await open()
    await moveTo('fin')
    await fireEvent.click(save())
    await closed()
    expect(said()).toEqual([SAVED])
  })

  it('the dialog says before the save that the room keeps its name, only while the name is being changed', async () => {
    mount(appData({ resources: [MATRIX] }))
    await open()
    expect(within(dialog()).queryByText(ROOM)).toBeNull()
    await rename('Präsidium')
    expect(within(dialog()).getByText(ROOM)).toBeTruthy()
  })

  it('the notes belong to the renamed committee only: another committee shown next gets none', async () => {
    const resources = [MATRIX, folder('failed')]
    const { rerender } = mount(appData({ resources }))
    await open()
    await rename('Präsidium')
    await fireEvent.click(save())
    await closed()
    expect(said()).toEqual([SAVED, expect.stringContaining(ROOM), LATER])
    const other = { id: '00000000-0000-7000-8000-000000000002', name: 'Kasse', description: null, kind: 'council', kind_label: null, parent_id: null }
    await rerender({ data: appData({ committee: other, resources }) as never, navigate: gone })
    await waitFor(() => expect(said().some((s) => s?.startsWith(ROOM))).toBe(false))
    expect(said()).not.toContain(LATER)
  })

  it('a folder that has not followed yet', async () => {
    for (const status of ['pending', 'failed']) {
      await renameTo(appData({ resources: [folder(status)] }))
      expect(said(), status).toEqual([SAVED, LATER])
      cleanup()
    }
  })

  it('a folder that followed needs no sentence, and a committee without a folder gets none', async () => {
    await renameTo(appData({ resources: [folder('ok')] }))
    expect(said()).toEqual([SAVED])
    cleanup()
    await renameTo(appData(), 'AG Bau/Verkehr')
    expect(said()).toEqual([SAVED])
  })

  it('a folder that cannot carry the name, although the server holds it as done', async () => {
    await renameTo(appData({ resources: [folder('ok')] }), 'AG Bau/Verkehr')
    expect(said()).toEqual([SAVED, NEVER])
  })
})

describe('keyboard and phone', () => {
  it('is a real form with a submit button, so Enter saves', async () => {
    mount(appData())
    await open()
    expect(save().type).toBe('submit')
    expect(save().closest('form')).toBe(nameField().closest('form'))
    const others = within(dialog()).getAllByRole('button').filter((button) => button !== save())
    expect(others.map((button) => button.getAttribute('type'))).toEqual(others.map(() => 'button'))
    expect(others).not.toHaveLength(0)
    await rename('Präsidium')
    await submit()
    await closed()
    expect(patches()).toHaveLength(1)
  })

  it('Escape closes the dialog', async () => {
    mount(appData())
    await open()
    await fireEvent.keyDown(nameField(), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('has labelled fields with the large text and 44 px targets', async () => {
    mount(kernelData())
    for (const cls of ['max-sm:min-h-[var(--touch-target-min)]', 'max-sm:min-w-[var(--touch-target-min)]']) expect(opener()!.className).toContain(cls)
    await open()
    for (const field of [nameField(), parentField()!]) {
      expect(field.className).toContain('min-h-[var(--touch-target-min)]')
      expect(field.className).toContain('text-base')
    }
    for (const button of within(dialog()).getAllByRole('button')) expect(button.className).toContain('min-h-[var(--touch-target-min)]')
  })

  it('refuses a name longer than the server takes', async () => {
    mount(appData())
    await open()
    expect(nameField().maxLength).toBe(200)
    expect(nameField().required).toBe(true)
  })
})

describe('who may see the committee', () => {
  const unit = (visibility: string) => ({ id: UNIT, name: 'Vorstand', description: null, kind: 'council', kind_label: null, parent_id: null, visibility })
  const data = (visibility: string, over: Record<string, unknown> = {}) => appData({ committee: unit(visibility), publishedMinutes: 4, ...over })
  const radio = (name: string) => within(dialog()).getByRole('radio', { name }) as HTMLInputElement
  const choose = (name: string) => fireEvent.click(radio(name))
  const yes = () => within(dialog()).queryByRole('checkbox', { name: 'Ja, öffentlich machen' }) as HTMLInputElement | null
  const dialogText = () => dialog().textContent!.replace(/\s+/g, ' ')
  const OPENS = 'Veröffentlichte Protokolle, die damit ins öffentliche Portal kommen, auch ältere: 4'
  const CLOSES = 'Veröffentlichte Protokolle, die aus dem öffentlichen Portal verschwinden: 4'

  it('the page says which it is', () => {
    const line = () => screen.getByTestId('committee-visibility').textContent!.replace(/\s+/g, ' ').trim()
    mount(data('committee_only'))
    expect(line()).toBe('Nicht öffentlich: Nur Mitglieder des Gremiums und Administratoren sehen Termine, Protokolle, Beschlüsse und Mitgliederliste. Termine, die eine Wahl einträgt, sehen alle Angemeldeten.')
    cleanup()
    // also for a person who cannot change it
    mount(data('all_members', { isAdmin: false }))
    expect(line()).toBe('Öffentlich: Alle Mitglieder sehen das Gremium und seine Mitgliederliste. Name, Beschreibung und veröffentlichte Protokolle stehen im öffentlichen Portal.')
  })

  it('the dialog starts at what the committee has and says nothing about a change before one is chosen', async () => {
    mount(data('all_members'))
    await open()
    expect([radio('Öffentlich').checked, radio('Nicht öffentlich').checked]).toEqual([true, false])
    expect(save().disabled).toBe(true)
    expect(yes()).toBeNull()
    expect(dialogText()).not.toContain('aus dem öffentlichen Portal')
  })

  it('opening says the number of published minutes and saves only after a clear yes', async () => {
    mount(data('committee_only'))
    await open()
    await choose('Öffentlich')
    expect(dialogText()).toContain(OPENS)
    expect(dialogText()).toContain('Alle Mitglieder sehen dann das Gremium, seine Mitgliederliste und die Beschlüsse aus veröffentlichten Protokollen, und alle Angemeldeten sehen seine Termine im Kalender.')
    expect(yes()!.checked).toBe(false)
    expect(save().disabled).toBe(true)
    await submit()
    expect(patches()).toEqual([])
    await fireEvent.click(yes()!)
    expect(save().disabled).toBe(false)
    await fireEvent.click(save())
    await closed()
    expect(patches().map((c) => c.body)).toEqual([{ visibility: 'all_members' }])
    expect(nav.invalidateAll).toHaveBeenCalled()
  })

  it('a yes counts for the choice it was given with: choosing again asks again', async () => {
    mount(data('committee_only'))
    await open()
    await choose('Öffentlich')
    await fireEvent.click(yes()!)
    await choose('Nicht öffentlich')
    await choose('Öffentlich')
    expect(yes()!.checked).toBe(false)
    expect(save().disabled).toBe(true)
  })

  it('closing says before the save what leaves the portal, and needs no tick', async () => {
    mount(data('all_members'))
    await open()
    await choose('Nicht öffentlich')
    expect(dialogText()).toContain(CLOSES)
    expect(dialogText()).toContain('Links darauf führen dann ins Leere.')
    expect(dialogText()).toContain('Ein PDF kann noch bis zu fünf Minuten aus einem Zwischenspeicher kommen.')
    expect(yes()).toBeNull()
    await fireEvent.click(save())
    await closed()
    expect(patches().map((c) => c.body)).toEqual([{ visibility: 'committee_only' }])
  })

  const spoken = (element: HTMLElement) => element.textContent!.replace(/\s+/g, ' ').trim()

  it.each([
    ['committee_only', 'Öffentlich', /auch ältere: 4/],
    ['all_members', 'Nicht öffentlich', /verschwinden: 4/],
  ])('from %s: what the choice does appears in a status region that was there before, so it is read out', async (visibility, choice, sentence) => {
    mount(data(visibility))
    await open()
    const region = within(dialog()).getByRole('status')
    expect(spoken(region)).toBe('')
    await choose(choice)
    expect(within(dialog()).getByRole('status')).toBe(region)
    expect(spoken(region)).toMatch(sentence)
    // the region is read as a whole on every change: the tick is not part of it
    expect(region.querySelector('input')).toBeNull()
  })

  it('the tick and Save are described by what opening does', async () => {
    mount(data('committee_only'))
    await open()
    await choose('Öffentlich')
    expect(yes()).toHaveAccessibleDescription(/auch ältere: 4/)
    await fireEvent.click(yes()!)
    expect(save()).toHaveAccessibleDescription(/auch ältere: 4/)
  })

  it('Save is described by what closing does, and by nothing where the visibility stays', async () => {
    mount(data('all_members'))
    await open()
    await rename('Präsidium')
    expect(save().hasAttribute('aria-describedby')).toBe(false)
    await choose('Nicht öffentlich')
    expect(save()).toHaveAccessibleDescription(/verschwinden: 4/)
  })

  it('a visibility that was not changed does not wait out the second factor', async () => {
    answer = { status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } }
    const onKernel = (visibility: string) => kernelData({ committee: unit(visibility), publishedMinutes: 4 })
    mount(onKernel('committee_only'))
    await open()
    await rename('Präsidium')
    await fireEvent.click(save())
    await waitFor(() => expect(gone).toHaveBeenCalled())
    cleanup()
    calls = []
    answer = { status: 200, body: { success: true, data: {} } }

    // somebody else opened the committee in between
    mount(onKernel('all_members'))
    await waitFor(() => expect(nameField().value).toBe('Präsidium'))
    expect(radio('Öffentlich').checked).toBe(true)
    await fireEvent.click(save())
    await closed()
    expect(patches().map((c) => c.body)).toEqual([{ name: 'Präsidium' }])
  })

  it('a rename sends no visibility', async () => {
    mount(data('all_members'))
    await open()
    await rename('Präsidium')
    await fireEvent.click(save())
    await closed()
    expect(patches().map((c) => c.body)).toEqual([{ name: 'Präsidium' }])
  })

  it('the choice waits out the second factor, the yes does not', async () => {
    answer = { status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } }
    const onKernel = () => kernelData({ committee: unit('committee_only'), publishedMinutes: 4 })
    mount(onKernel())
    await open()
    await rename('Präsidium')
    await choose('Öffentlich')
    await fireEvent.click(yes()!)
    await fireEvent.click(save())
    await waitFor(() => expect(gone).toHaveBeenCalled())
    cleanup()
    calls = []

    mount(onKernel())
    await waitFor(() => expect(radio('Öffentlich').checked).toBe(true))
    expect(yes()!.checked).toBe(false)
    expect(save().disabled).toBe(true)
    expect(calls).toEqual([])
  })
})
