// Who gets an edit token for minutes. An edit token is a write and needs a place on the committee's roster (or
// a governance administrator). The route runs with the real roles and the real rule for who reads minutes; only
// the data behind them is made up.
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('$lib/server/config', async (orig) => ({
  ...(await orig<typeof import('$lib/server/config')>()),
  readConfig: () => ({ modules: { files: true } }),
}))

const h = vi.hoisted(() => ({ getProtocol: vi.fn(), getOrgUnit: vi.fn(), isMemberOf: vi.fn(), token: vi.fn() }))
vi.mock('$lib/server/protocols/protocol-db', () => ({ getProtocol: h.getProtocol }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: h.getOrgUnit,
  isMemberOf: h.isMemberOf,
  getOrgUnitIdsForUser: vi.fn(),
}))

import { GET } from './+server'
import { Role } from '$lib/auth'
import { registerProtocolDocumentPort, _resetRuntimeRegistryForTests } from '$lib/server/modules/runtime-registry'
import type { ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'

const COLUMNS = [
  ['draft', 'all_members'],
  ['draft', 'committee_only'],
  ['submitted', 'all_members'],
  ['submitted', 'committee_only'],
  ['published', 'all_members'],
  ['published', 'committee_only'],
] as const

type Answers = [number, number, number, number, number, number]
const EDITS: Answers = [200, 200, 403, 403, 403, 403]
const READS_ONLY: Answers = [403, 403, 403, 403, 403, 403]
// Off the roster nothing unpublished is there, and published minutes of an all_members unit are not drafts.
const OUTSIDE: Answers = [404, 404, 404, 404, 403, 404]

// role, on the roster, guest editing switched on, the status of the answer per column
const TABLE: [Role, boolean, boolean, Answers][] = [
  [Role.Guest, true, false, READS_ONLY],
  [Role.Guest, true, true, EDITS],
  [Role.Guest, false, false, OUTSIDE],
  [Role.Guest, false, true, OUTSIDE],
  [Role.Member, true, false, EDITS],
  [Role.Member, true, true, EDITS],
  [Role.Member, false, false, OUTSIDE],
  [Role.Member, false, true, OUTSIDE],
  [Role.Finance, true, false, EDITS],
  [Role.Finance, true, true, EDITS],
  [Role.Finance, false, false, OUTSIDE],
  [Role.Finance, false, true, OUTSIDE],
  [Role.Vorstand, true, false, EDITS],
  [Role.Vorstand, true, true, EDITS],
  [Role.Vorstand, false, false, OUTSIDE],
  [Role.Vorstand, false, true, OUTSIDE],
  [Role.Auditor, true, false, READS_ONLY],
  [Role.Auditor, true, true, EDITS],
  [Role.Auditor, false, false, OUTSIDE],
  [Role.Auditor, false, true, OUTSIDE],
  [Role.CouncilAdmin, true, false, EDITS],
  [Role.CouncilAdmin, true, true, EDITS],
  [Role.CouncilAdmin, false, false, EDITS],
  [Role.CouncilAdmin, false, true, EDITS],
  [Role.ITAdmin, true, false, EDITS],
  [Role.ITAdmin, true, true, EDITS],
  [Role.ITAdmin, false, false, EDITS],
  [Role.ITAdmin, false, true, EDITS],
]

const CASES = TABLE.flatMap(([role, onRoster, guestEdit, answers]) =>
  COLUMNS.map(([status, visibility], column) => ({ role, onRoster, guestEdit, status, visibility, answer: answers[column]! })),
)

async function ask(role: Role): Promise<number> {
  const id = '123e4567-e89b-12d3-a456-426614174001'
  try {
    const res = (await GET({
      locals: { user: { id: 'u1', roles: [role] } },
      params: { id },
      url: new URL(`https://kunde.example/api/protocols/${id}/wopi-token`),
    } as never)) as Response
    return res.status
  } catch (err) {
    return (err as { status?: number }).status ?? 0
  }
}

function arrange(one: (typeof CASES)[number]) {
  h.getProtocol.mockResolvedValue({
    id: 'p1',
    committee_id: 'unit-1',
    status: one.status,
    guest_edit_enabled: one.guestEdit,
    nextcloud_draft_path: '/protocols/drafts/p1.odt',
  })
  h.getOrgUnit.mockResolvedValue({ id: 'unit-1', visibility: one.visibility })
  h.isMemberOf.mockResolvedValue(one.onRoster)
}

beforeEach(() => {
  vi.clearAllMocks()
  h.token.mockResolvedValue({ editorUrl: 'http://editor/x', tokenTtl: 60 })
  _resetRuntimeRegistryForTests()
  registerProtocolDocumentPort({ getDraftWopiToken: h.token } as unknown as ProtocolDocumentPort)
})

describe('who gets an edit token', () => {
  it.each(CASES)(
    '$role, on roster $onRoster, guest editing $guestEdit, $status in $visibility: $answer',
    async (one) => {
      arrange(one)

      expect(await ask(one.role)).toBe(one.answer)
      expect(h.token).toHaveBeenCalledTimes(one.answer === 200 ? 1 : 0)
    },
  )
})

describe('the roster is asked at most once for an edit token', () => {
  it.each(CASES)('$role, on roster $onRoster, guest editing $guestEdit, $status in $visibility', async (one) => {
    arrange(one)
    const administrator = one.role === Role.CouncilAdmin || one.role === Role.ITAdmin
    // published minutes of an all_members unit are read by everybody signed in: no need to ask
    const asked = administrator || (one.status === 'published' && one.visibility === 'all_members') ? 0 : 1

    await ask(one.role)

    expect(h.isMemberOf.mock.calls).toStrictEqual(Array.from({ length: asked }, () => ['unit-1', 'u1']))
  })
})
