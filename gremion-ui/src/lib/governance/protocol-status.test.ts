import { describe, it, expect } from 'vitest'
import { PROTOCOL_STATUS_VIEW, protocolStatusView, type ProtocolStatus } from './protocol-status'
import type { ProtokollRow } from '$lib/server/governance/protocols-db'
import type { ProtocolStatus as StoredProtocolStatus } from '$lib/server/protocols/protocol-db'

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

// Compile-time guards (svelte-check): the states the lists can receive are exactly the states the
// view table names, so a state added to the store or to the list rows is a type error here until
// PROTOCOL_STATUS_VIEW names it.
const listRowStates: Same<ProtokollRow['status'], ProtocolStatus> = true
const storedStates: Same<StoredProtocolStatus, ProtocolStatus> = true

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
    // untyped JSON can still carry a value outside the union
    expect(protocolStatusView('archived' as ProtocolStatus).label).toBe('Entwurf')
  })

  it('the list rows and the store use the states the table names (compile-time guards above)', () => {
    expect([listRowStates, storedStates]).toEqual([true, true])
  })
})
