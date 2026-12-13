import { describe, test, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup } from '@testing-library/svelte'
import AttendanceSection from './AttendanceSection.svelte'

// Finding 3 (E2E 2026-11-11): the quorum line ("Nicht beschlussfähig") only
// changed after a reload. The section owns the chips and the quorum pill, so a
// saved click must move both; a failed save must move neither.

const voting = () => [
  { user_id: 'u-1', status: 'present' as const, displayName: 'Anna Beispiel' },
  { user_id: 'u-2', status: 'present' as const, displayName: 'Ben Muster' },
  { user_id: 'u-3', status: 'absent' as const, displayName: 'Cora Probe' },
]
const advisory = () => [
  { user_id: 'u-9', status: 'absent' as const, displayName: 'Dora Gast' },
]

function stubFetch(status: number) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const props = () => ({ attendance: voting(), advisoryAttendance: advisory(), isAdmin: true, protocolId: 'p-1' })

describe('AttendanceSection', () => {
  test('renders the quorum line from the roster', () => {
    const { getByText } = render(AttendanceSection, { props: props() })
    expect(getByText('Beschlussfähig 2/3')).toBeTruthy()
  })

  test('a 200 on a present member updates chip and quorum line without a reload', async () => {
    stubFetch(200)
    const { getByRole, getByText, queryByText } = render(AttendanceSection, { props: props() })
    await fireEvent.click(getByRole('button', { name: 'Anna Beispiel: anwesend' }))
    await waitFor(() => expect(getByRole('button', { name: 'Anna Beispiel: abwesend' })).toBeTruthy())
    expect(getByText('Nicht beschlussfähig')).toBeTruthy()
    expect(queryByText('Beschlussfähig 2/3')).toBeNull()
  })

  test('a 200 on an excused member makes the meeting quorate again', async () => {
    stubFetch(200)
    const { getByRole, getByText } = render(AttendanceSection, {
      props: {
        ...props(),
        attendance: [
          { user_id: 'u-1', status: 'present', displayName: 'Anna Beispiel' },
          { user_id: 'u-2', status: 'excused', displayName: 'Ben Muster' },
          { user_id: 'u-3', status: 'absent', displayName: 'Cora Probe' },
        ],
      },
    })
    expect(getByText('Nicht beschlussfähig')).toBeTruthy()
    // excused -> present
    await fireEvent.click(getByRole('button', { name: 'Ben Muster: entschuldigt' }))
    await waitFor(() => expect(getByRole('button', { name: 'Ben Muster: anwesend' })).toBeTruthy())
    expect(getByText('Beschlussfähig 2/3')).toBeTruthy()
  })

  test('a 500 changes neither the chip nor the quorum line and shows the error', async () => {
    stubFetch(500)
    const { getByRole, getByText, queryByText } = render(AttendanceSection, { props: props() })
    await fireEvent.click(getByRole('button', { name: 'Anna Beispiel: anwesend' }))
    await waitFor(() => expect(getByRole('alert').textContent).toMatch(/nicht gespeichert/))
    expect(getByRole('button', { name: 'Anna Beispiel: anwesend' })).toBeTruthy()
    expect(getByText('Beschlussfähig 2/3')).toBeTruthy()
    expect(queryByText('Nicht beschlussfähig')).toBeNull()
  })

  test('advisory members never count toward the quorum', async () => {
    stubFetch(200)
    const { getByRole, getByText } = render(AttendanceSection, { props: props() })
    await fireEvent.click(getByRole('button', { name: 'Dora Gast: abwesend' }))
    await waitFor(() => expect(getByRole('button', { name: 'Dora Gast: entschuldigt' })).toBeTruthy())
    await fireEvent.click(getByRole('button', { name: 'Dora Gast: entschuldigt' }))
    await waitFor(() => expect(getByRole('button', { name: 'Dora Gast: anwesend' })).toBeTruthy())
    expect(getByText('Beschlussfähig 2/3')).toBeTruthy()
  })

  test('an empty voting roster is not quorate', () => {
    const { getByText } = render(AttendanceSection, {
      props: { ...props(), attendance: [], advisoryAttendance: [] },
    })
    expect(getByText('Nicht beschlussfähig')).toBeTruthy()
  })

  // Same-route client navigation (another protocol of the committee, browser
  // back/forward) keeps the component alive and only swaps the props.
  test('new roster props (navigation to another protocol) replace chips and quorum line', async () => {
    const { getByRole, getByText, queryByText, rerender } = render(AttendanceSection, { props: props() })
    expect(getByText('Beschlussfähig 2/3')).toBeTruthy()
    await rerender({
      attendance: [
        { user_id: 'u-1', status: 'absent', displayName: 'Anna Beispiel' },
        { user_id: 'u-2', status: 'absent', displayName: 'Ben Muster' },
        { user_id: 'u-3', status: 'absent', displayName: 'Cora Probe' },
      ],
      advisoryAttendance: [],
      protocolId: 'p-2',
    })
    expect(getByRole('button', { name: 'Anna Beispiel: abwesend' })).toBeTruthy()
    expect(getByText('Nicht beschlussfähig')).toBeTruthy()
    expect(queryByText('Beschlussfähig 2/3')).toBeNull()
    expect(queryByText('Dora Gast')).toBeNull()
  })

  test('a click after the props changed saves against the new protocol with its own status', async () => {
    stubFetch(200)
    const { getByRole, rerender } = render(AttendanceSection, { props: props() })
    await rerender({
      attendance: [{ user_id: 'u-1', status: 'absent', displayName: 'Anna Beispiel' }],
      advisoryAttendance: [],
      protocolId: 'p-2',
    })
    await fireEvent.click(getByRole('button', { name: 'Anna Beispiel: abwesend' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(String(url)).toContain('p-2')
    expect(String(init.body)).not.toContain('"present"')
  })

  // The page keeps the quorum the server loaded until the roster really changes:
  // a roster that is empty or differs from the server's count must not overwrite it.
  test('onQuorum is silent on render and on reseed, and reports only a saved change', async () => {
    stubFetch(200)
    const onQuorum = vi.fn()
    const { getByRole, rerender } = render(AttendanceSection, { props: { ...props(), onQuorum } })
    expect(onQuorum).not.toHaveBeenCalled()
    await rerender({ attendance: [], advisoryAttendance: [], protocolId: 'p-2', onQuorum })
    expect(onQuorum).not.toHaveBeenCalled()
    await rerender({ ...props(), onQuorum })
    expect(onQuorum).not.toHaveBeenCalled()
    await fireEvent.click(getByRole('button', { name: 'Anna Beispiel: anwesend' }))
    await waitFor(() => expect(onQuorum).toHaveBeenCalledTimes(1))
    expect(onQuorum).toHaveBeenLastCalledWith({ eligibleVotingCount: 3, presentVotingCount: 1, quorate: false })
  })

  test('a failed save reports nothing', async () => {
    stubFetch(500)
    const onQuorum = vi.fn()
    const { getByRole } = render(AttendanceSection, { props: { ...props(), onQuorum } })
    await fireEvent.click(getByRole('button', { name: 'Anna Beispiel: anwesend' }))
    await waitFor(() => expect(getByRole('button', { name: 'Anna Beispiel: anwesend' })).toBeTruthy())
    expect(onQuorum).not.toHaveBeenCalled()
  })
})

describe('AttendanceSection: locked', () => {
  test('says why the roster is locked and disables every chip of both lists', () => {
    const { getByText, getAllByRole } = render(AttendanceSection, {
      props: { ...props(), lockedReason: 'Nach dem Einreichen ist die Anwesenheit gesperrt.' },
    })
    expect(getByText('Nach dem Einreichen ist die Anwesenheit gesperrt.')).toBeTruthy()
    const chips = getAllByRole('button') as HTMLButtonElement[]
    expect(chips).toHaveLength(4)
    expect(chips.every((c) => c.disabled)).toBe(true)
  })

  test('shows no lock note on an open roster', () => {
    const { queryByText } = render(AttendanceSection, { props: props() })
    expect(queryByText(/gesperrt/)).toBeNull()
  })
})

// A click on a chip cycles anwesend, abwesend, entschuldigt, and nothing on the page said so.
describe('AttendanceSection cycle hint', () => {
  const HINT = 'Ein Klick auf einen Namen wechselt den Status: anwesend, abwesend, entschuldigt.'

  test('an admin who can change the roster sees the hint once, and each chip is described by it', () => {
    const { getAllByText, getAllByRole } = render(AttendanceSection, { props: props() })
    const hints = getAllByText(HINT)
    expect(hints).toHaveLength(1)
    const chips = getAllByRole('button')
    expect(chips).toHaveLength(4)
    for (const chip of chips) expect(chip.getAttribute('aria-describedby')).toBe(hints[0].id)
  })

  test('no hint when the roster is locked or the viewer is not an admin', () => {
    const locked = render(AttendanceSection, { props: { ...props(), lockedReason: 'Das Protokoll ist eingereicht.' } })
    expect(locked.queryByText(HINT)).toBeNull()
    for (const chip of locked.getAllByRole('button')) expect(chip.getAttribute('aria-describedby')).toBeNull()
    cleanup()
    const reader = render(AttendanceSection, { props: { ...props(), isAdmin: false } })
    expect(reader.queryByText(HINT)).toBeNull()
  })
})
