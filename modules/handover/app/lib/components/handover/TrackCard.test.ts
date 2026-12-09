import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import TrackCard from './TrackCard.svelte'
import source from './TrackCard.svelte?raw'
import { cssDeclarations, phoneRuleViolations } from './phone-rules'
import type { TrackCard as TrackCardData } from '$lib/handover/track-card'

const text = de as Record<string, string>
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const card = (over: Partial<TrackCardData> = {}): TrackCardData => ({
  id: TRACK,
  key: 'finanzreferat',
  name: 'Finanzreferat',
  description: 'Alles rund ums Geld',
  countersignRequired: false,
  archived: false,
  modules: [],
  bindings: [{ id: 'b1', kind: 'role', roleId: 'r1', orgUnitId: null, roleName: 'Finanzreferentin', unitName: 'StuRa' }],
  ...over,
})

afterEach(cleanup)

describe('TrackCard', () => {
  it('is one link to the track page with its name, description and the offices it applies to', () => {
    render(TrackCard, { track: card() })
    const link = screen.getByRole('link') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe(`/handover/tracks/${TRACK}`)
    expect(screen.getByRole('heading', { name: 'Finanzreferat' })).toBeTruthy()
    expect(screen.getByText('Alles rund ums Geld')).toBeTruthy()
    expect(screen.getByText(text['handover.admin.bindingRole']!.replace('{role}', 'Finanzreferentin').replace('{unit}', 'StuRa'))).toBeTruthy()
  })

  it('a whole body, an office that is gone and no binding at all each read as what they are', () => {
    render(TrackCard, {
      track: card({
        bindings: [
          { id: 'b1', kind: 'org_unit', roleId: null, orgUnitId: 'u1', roleName: null, unitName: 'Fachschaftsrat' },
          { id: 'b2', kind: 'role', roleId: 'r2', orgUnitId: null, roleName: null, unitName: null },
        ],
      }),
    })
    expect(screen.getByText('Fachschaftsrat')).toBeTruthy()
    expect(screen.getByText(text['handover.track.bindingGone']!)).toBeTruthy()
    cleanup()
    render(TrackCard, { track: card({ bindings: [] }) })
    expect(screen.getByText(text['handover.track.unbound']!)).toBeTruthy()
  })

  it('marks an archived track, a countersignature and the number of contributing modules', () => {
    render(TrackCard, { track: card({ archived: true, countersignRequired: true, modules: ['board', 'files'] }) })
    expect(screen.getByText(text['handover.track.archived']!)).toBeTruthy()
    expect(screen.getByText(text['handover.track.countersign']!)).toBeTruthy()
    expect(screen.getByText(text['handover.track.contributions']!.replace('{count}', '2'))).toBeTruthy()
  })

  it('shows no marks for a plain track', () => {
    render(TrackCard, { track: card() })
    expect(screen.queryByText(text['handover.track.archived']!)).toBeNull()
    expect(screen.queryByText(text['handover.track.countersign']!)).toBeNull()
  })

  it('a long unbroken name wraps inside the card', () => {
    expect(cssDeclarations(source, '.track-name').get('overflow-wrap')).toBe('anywhere')
    expect(cssDeclarations(source, '.track-card').get('min-width')).toBe('0')
  })

  it('phones: the card link is a 44 px touch target', () => {
    const { container } = render(TrackCard, { track: card() })
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
