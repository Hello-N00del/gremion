import { describe, it, expect } from 'vitest'
import { PROTOCOL_STATUS_VIEW, protocolStatusView } from './protocol-status'

describe('protocolStatusView', () => {
  it('names all three states of a minutes record', () => {
    expect(protocolStatusView('draft')).toMatchObject({ label: 'Entwurf', linkLabel: 'Bearbeiten', tone: 'neutral' })
    expect(protocolStatusView('submitted')).toMatchObject({ label: 'Eingereicht', linkLabel: 'Öffnen', tone: 'warn' })
    expect(protocolStatusView('published')).toMatchObject({ label: 'Veröffentlicht', linkLabel: 'Öffnen', tone: 'success' })
  })

  it('a submitted record never reads as a draft', () => {
    expect(protocolStatusView('submitted').label).not.toBe(protocolStatusView('draft').label)
    expect(protocolStatusView('submitted').compactLabel).not.toBe(protocolStatusView('draft').compactLabel)
  })

  it('has an entry for every status and falls back to the draft wording for an unknown value', () => {
    expect(Object.keys(PROTOCOL_STATUS_VIEW).sort()).toEqual(['draft', 'published', 'submitted'])
    expect(protocolStatusView('archived').label).toBe('Entwurf')
  })
})
