// Fixtures shared by the tests of the event screens' loads and actions (never imported by a screen).
import type { EventView, Signatory } from './backend/events-client'

export const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
export const SIBLING = '0192f0c4-0000-7000-8000-0000000000e2'
export const SNAP = '0192f0c4-0000-7000-8000-0000000000f1'
export const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
export const SECTION = '0192f0c4-0000-7000-8000-0000000000b1'
export const UNIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const OTHER_UNIT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

export const signatory = (over: Partial<Signatory> = {}): Signatory => ({
  id: '0192f0c4-0000-7000-8000-0000000000c1',
  partyKind: 'outgoing',
  userId: 'alice',
  displayName: 'Alice Example',
  capacity: null,
  stepUpAt: null,
  signedAt: null,
  ...over,
})

export const eventView = (over: Partial<EventView> = {}): EventView => ({
  id: EVENT,
  trackId: TRACK,
  state: 'HANDOFF',
  outgoingUserId: 'alice',
  incomingUserId: 'bob',
  termEnd: '2027-03-31',
  signatories: [
    signatory(),
    signatory({ id: '0192f0c4-0000-7000-8000-0000000000c2', partyKind: 'incoming', userId: 'bob', displayName: 'Bob Example' }),
  ],
  gaps: [],
  steps: [],
  contributions: [],
  questions: [],
  gate: { ok: true, items: [] },
  floor: { ok: false, missing: ['outgoing_attestation'] },
  frozen: false,
  snapshotPending: false,
  snapshotId: null,
  createdAt: '2027-03-01T10:00:00.000Z',
  signedAt: null,
  ...over,
})

export const trackView = (over: Record<string, unknown> = {}) => ({
  id: TRACK,
  key: 'finanzreferat',
  name: 'Finanzreferat',
  description: null,
  countersignRequired: false,
  proposalWindowDays: 60,
  createdBy: 'root',
  createdAt: '2027-01-01T00:00:00.000Z',
  archivedAt: null,
  bindings: [{ id: 'b1', kind: 'org_unit', roleId: null, orgUnitId: UNIT, resolvedOrgUnitId: UNIT }],
  modules: [] as string[],
  ...over,
})

export const sectionView = (over: Record<string, unknown> = {}) => ({
  id: SECTION,
  trackId: TRACK,
  sectionType: 'contacts',
  sourceKind: 'guided',
  moduleId: null,
  title: 'Ansprechpersonen',
  body: null,
  required: true,
  sortOrder: 10,
  updatedBy: 'alice',
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
  ...over,
})
