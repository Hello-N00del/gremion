// The voter list of the election wizard. The committee's members come with an address only for who may read it, so the wizard takes a
// person off the list by account id, and shows an address line only where the answer carries one.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/svelte'
import { m } from '$lib/i18n/paraglide/messages.js'
import Page from './+page.svelte'

vi.mock('$env/dynamic/public', () => ({ env: {} }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(() => Promise.resolve()) }))

const MEMBERS = [
  { user_keycloak_id: 'u-anna', name: 'Anna Berg', email: null },
  { user_keycloak_id: 'u-ben', name: 'Ben Cole', email: null },
  { user_keycloak_id: 'u-own', name: 'Cara Own', email: 'own@example.org' },
]

const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
afterEach(() => vi.unstubAllGlobals())

const byId = (id: string) => document.getElementById(id) as HTMLElement
const next = () => fireEvent.click(screen.getByRole('button', { name: m['elections.next']() }))
const tick = (name: string) => screen.getByRole('checkbox', { name: m['elections.include']({ name }) }) as HTMLInputElement

async function openVoterStep(sent: Record<string, unknown>[]) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (url === '/api/governance/committees/c1/members') return answer({ data: MEMBERS })
    if (url === '/api/elections' && init?.method === 'POST') {
      sent.push(JSON.parse(init.body!) as Record<string, unknown>)
      return answer({ success: true, data: { uuid: 'e1' } })
    }
    throw new Error(`unexpected request ${url}`)
  }))
  render(Page, { props: { data: { committees: [{ id: 'c1', name: 'Committee' }] } } as never })
  await fireEvent.input(byId('title'), { target: { value: 'Election' } })
  await fireEvent.input(byId('shortName'), { target: { value: 'election' } })
  await fireEvent.change(byId('committee'), { target: { value: 'c1' } })
  await next()
  await fireEvent.input(byId('q-0'), { target: { value: 'Who?' } })
  for (const [i, field] of Array.from(document.querySelectorAll('.wiz-ans-row input')).entries()) {
    await fireEvent.input(field, { target: { value: `Option ${i + 1}` } })
  }
  await next()
  await vi.waitFor(() => expect(tick('Anna Berg')).toBeInTheDocument())
}

describe('the voter list of the election wizard', () => {
  it('shows an address line only for a person whose address the answer carries', async () => {
    await openVoterStep([])
    expect(Array.from(document.querySelectorAll('.wiz-voter .em'), (line) => line.textContent)).toEqual(['own@example.org'])
  })

  it('takes exactly the unticked person off the list, by account id', async () => {
    const sent: Record<string, unknown>[] = []
    await openVoterStep(sent)
    await fireEvent.click(tick('Anna Berg'))
    expect(tick('Anna Berg').checked).toBe(false)
    expect(tick('Ben Cole').checked).toBe(true)
    await next()
    await fireEvent.input(byId('startsAt'), { target: { value: '2030-01-10T10:00' } })
    await fireEvent.input(byId('endsAt'), { target: { value: '2030-01-11T10:00' } })
    await next()
    await fireEvent.click(screen.getByRole('button', { name: m['elections.createElection']() }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ committeeId: 'c1', removedVoterIds: ['u-anna'] })
  })
})

// The dates the form enters into the calendar are seen beyond the committee: the line under the box says so.
describe('the calendar box of the election wizard', () => {
  it('says under the box who sees title and dates, in German and in English', async () => {
    await openVoterStep([])
    await next()
    const box = screen.getByRole('checkbox', { name: m['elections.createCalendarEntryCommittee']() })
    expect(box.closest('label')?.querySelector('.em')?.textContent).toContain(
      'Titel und Zeiten sehen alle Angemeldeten, auch Gäste, auch bei einem nicht öffentlichen Gremium.',
    )
    expect(m['elections.startEndEnteredCommittee']({}, { locale: 'en' })).toContain(
      'Everyone who is signed in sees title and dates, guests too, also for a committee that is not public.',
    )
  })
})
