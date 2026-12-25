// The committee page and the files folder: the button is there for who may manage the structure of a committee without a folder, it asks once, and it
// says what came of it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/svelte'

const nav = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => nav)

import Page from './+page.svelte'

const UNIT = '00000000-0000-7000-8000-000000000001'
const DATA = {
  committee: { id: UNIT, name: 'Vorstand', description: null },
  members: [],
  roles: [],
  history: [],
  resources: [],
  user: { id: 'admin', roles: [] },
  isAdmin: true,
}
const mount = (over: Record<string, unknown>) => render(Page, { props: { data: { ...DATA, ...over } } as never })

let calls: { url: string; method: string }[] = []
let answer: () => Promise<Response>
const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  calls = []
  nav.invalidateAll.mockClear()
  answer = reply(200, { success: true, state: 'created' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET' })
      return answer()
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

const button = () => screen.queryByRole('button', { name: 'Dateiordner anlegen' }) as HTMLButtonElement | null
async function pressAndConfirm() {
  await fireEvent.click(button()!)
  await fireEvent.click(screen.getByRole('button', { name: 'Ordner anlegen' }))
}

describe('the button', () => {
  it('is not there when the server offers nothing', () => {
    mount({})
    expect(button()).toBeNull()
  })

  it('is not there for a person who does not manage the structure', () => {
    mount({ folder: 'offer', isAdmin: false })
    expect(button()).toBeNull()
  })

  it('is not there for the council role where the kernel roster refuses the structure', () => {
    mount({ folder: 'offer', roster: 'kernel', rights: { editRoster: false, editRoles: false, editStructure: false, editUnit: undefined } })
    // the block of page actions is there (the delete button); only the folder button is missing from it
    expect(screen.getByRole('button', { name: /löschen/ })).toBeTruthy()
    expect(button()).toBeNull()
  })

  it('is there on the kernel roster for who may edit the structure, without the council role', () => {
    mount({ folder: 'offer', isAdmin: false, roster: 'kernel', rights: { editRoster: false, editRoles: false, editStructure: true, editUnit: undefined } })
    expect(button()).not.toBeNull()
  })

  it('says that a folder is asked for and not finished, and can be pressed', () => {
    mount({ folder: 'pending' })
    expect(screen.getByText(/noch nicht fertig eingerichtet/)).toBeTruthy()
    expect(button()).not.toBeNull()
  })

  it('says the same, without the council role, of a folder that exists and is not finished', () => {
    mount({
      folder: 'pending',
      isAdmin: false,
      roster: 'kernel',
      rights: { editRoster: false, editRoles: false, editStructure: true, editUnit: undefined },
      resources: [{ subsystem: 'nextcloud', status: 'failed', external_id: '7:ou-x', last_error: 'member sync: account not made' }],
    })
    expect(screen.getByText(/noch nicht fertig eingerichtet/)).toBeTruthy()
    expect(button()).not.toBeNull()
  })
})

describe('pressing it', () => {
  it('asks once before anything is sent, and can be left', async () => {
    mount({ folder: 'offer' })
    await fireEvent.click(button()!)
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('Vorstand')
    expect(dialog.textContent).toContain('untergeordneter Gremien')
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
    expect(calls).toEqual([])
  })

  it('creates the folder and says so', async () => {
    mount({ folder: 'offer' })
    await pressAndConfirm()
    expect(await screen.findByText('Der Dateiordner ist angelegt.')).toBeTruthy()
    expect(calls).toEqual([{ url: `/members/committees/${UNIT}/folder`, method: 'POST' }])
    expect(nav.invalidateAll).toHaveBeenCalled()
  })

  it('says that the folder is not finished yet and is tried again', async () => {
    answer = reply(207, { success: false, state: 'later', error: 'server text' })
    mount({ folder: 'offer' })
    await pressAndConfirm()
    expect(await screen.findByText(/24 Stunden lang von selbst weiter/)).toBeTruthy()
  })

  it('shows the sentence of a refusal', async () => {
    answer = reply(400, { success: false, code: 'folder_name', error: 'So kann kein Ordner heißen.' })
    mount({ folder: 'offer' })
    await pressAndConfirm()
    expect(await screen.findByText('So kann kein Ordner heißen.')).toBeTruthy()
  })

  it('says that the sign-in has expired when the answer is the sign-in page', async () => {
    // without a session the server sends a request outside /api/ on to the sign-in page, which fetch follows
    answer = async () => Object.defineProperty(new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html' } }), 'redirected', { value: true })
    mount({ folder: 'offer' })
    await pressAndConfirm()
    expect(await screen.findByText('Deine Anmeldung ist abgelaufen. Melde dich neu an.')).toBeTruthy()
    expect(screen.queryByText(/konnte nicht angelegt werden/)).toBeNull()
  })

  it('says that it failed when nothing came back', async () => {
    answer = async () => {
      throw new TypeError('network')
    }
    mount({ folder: 'offer' })
    await pressAndConfirm()
    expect(await screen.findByText(/konnte nicht angelegt werden/)).toBeTruthy()
  })

  it('cannot be pressed a second time while the request runs', async () => {
    let finish!: (r: Response) => void
    answer = () => new Promise<Response>((resolve) => (finish = resolve))
    mount({ folder: 'offer' })
    await pressAndConfirm()
    expect(button()!.disabled).toBe(true)
    finish(new Response(JSON.stringify({ success: true, state: 'created' }), { status: 200 }))
    await waitFor(() => expect(button()!.disabled).toBe(false))
  })
})
