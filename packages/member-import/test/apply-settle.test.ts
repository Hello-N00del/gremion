// The apply of a kernel-mode target (user management, U14): a target may refuse a row it must not place (a disabled or erased person is never reactivated),
// answer that a membership is already there, and settle the realm roles of everybody who is placed after the memberships are written. None of it
// changes the result of a target that does none of it.
import { describe, expect, it } from 'vitest'
import { applyImport, validateList, type MemberImportTarget, type PlacedRow, type Role } from '../src/index.ts'
import { BODIES, FakeTarget, fixtureVertical } from './helpers.ts'

const HEADER = 'name,email,body,role\n'
const LIST = `${HEADER}Ada Alpha,ada@x.example,Assembly,member\nBen Beta,ben@x.example,Assembly,member\nCy Gamma,cy@x.example,Assembly,member\n`

const report = () => validateList(LIST, { bodies: BODIES, roles: fixtureVertical().roles })
const roles = () => fixtureVertical().roles

/** A target that answers what a kernel target answers. */
class KernelLikeTarget extends FakeTarget {
  outcomeFor = new Map<string, 'present' | `skipped_${string}`>()
  settled: PlacedRow[][] = []
  skips: MemberImportTarget['skips']
  failing = new Map<number, string>()
  override async addMembership(m: { bodyId: string; userId: string; role: Role }) {
    const o = this.outcomeFor.get(m.userId)
    if (o) return o
    await super.addMembership(m)
    return 'added' as const
  }
  settle: MemberImportTarget['settle'] = async (placed) => {
    this.settled.push([...placed])
    return placed.filter((p) => this.failing.has(p.row)).map((p) => ({ row: p.row, code: this.failing.get(p.row)! }))
  }
}

describe('a target that answers nothing and settles nothing', () => {
  it('has the result it always had: no skipped, no projection', async () => {
    const t = new FakeTarget()
    const r = await applyImport(report(), roles(), t, report().sha256)
    expect(Object.keys(r).sort()).toEqual(['counts', 'rows', 'sha256', 'status'])
    expect(r.counts.created).toBe(3)
  })
})

describe('a row the target refuses', () => {
  it('is reported by row and code, is neither created nor unchanged, and is never settled; the others go on', async () => {
    const t = new KernelLikeTarget()
    t.preexisting('ben@x.example', 'u-ben')
    t.outcomeFor.set('u-ben', 'skipped_person_disabled')
    const r = await applyImport(report(), roles(), t, report().sha256)
    expect(r.status).toBe('applied')
    expect(r.counts).toMatchObject({ created: 2, unchanged: 0, rejected: 0 })
    expect(r.skipped).toEqual([{ row: 3, code: 'person_disabled' }])
    expect(t.settled[0]!.map((p) => p.row)).toEqual([2, 4])
    expect(JSON.stringify(r)).not.toMatch(/@|Ben|Beta/)
  })

  it('a membership that appeared between the read and the write counts as unchanged and is left as it is', async () => {
    const t = new KernelLikeTarget()
    t.preexisting('ada@x.example', 'u-ada')
    t.outcomeFor.set('u-ada', 'present')
    const r = await applyImport(report(), roles(), t, report().sha256)
    expect(r.counts).toMatchObject({ created: 2, unchanged: 1 })
    expect(r.skipped).toBeUndefined()
  })
})

describe('an existing account the target will not touch', () => {
  it('gets no account call, no role, no membership and no projection; the row is reported by code; the others go on', async () => {
    const t = new KernelLikeTarget()
    t.preexisting('ben@x.example', 'u-ben')
    t.skips = async (userId) => (userId === 'u-ben' ? 'person_disabled' : null)
    const r = await applyImport(report(), roles(), t, report().sha256)
    expect(r.skipped).toEqual([{ row: 3, code: 'person_disabled' }])
    expect(t.calls.filter((c) => c.includes('ben@') || c.includes('u-ben'))).toEqual([])
    expect(r.counts).toMatchObject({ created: 2, accounts_created: 2 })
    expect(t.settled[0]!.map((p) => p.row)).toEqual([2, 4])
  })

  it('is only asked for accounts that exist: a new address is never refused', async () => {
    const t = new KernelLikeTarget()
    const asked: string[] = []
    t.skips = async (userId) => {
      asked.push(userId)
      return null
    }
    await applyImport(report(), roles(), t, report().sha256)
    expect(asked).toEqual([])
  })
})

describe('settle', () => {
  it('runs once, after every membership is written, with every placed row', async () => {
    const t = new KernelLikeTarget()
    let writtenBeforeSettle = -1
    const settle = t.settle!
    t.settle = async (placed) => {
      writtenBeforeSettle = t.calls.filter((c) => c.startsWith('member:')).length
      return settle(placed)
    }
    const r = await applyImport(report(), roles(), t, report().sha256)
    expect(writtenBeforeSettle).toBe(3)
    expect(t.settled).toHaveLength(1)
    expect(r.projection).toEqual({ projected: 3, failed: [] })
  })

  it('a failed projection is reported per row by code, leaves the membership, and a rerun settles the unchanged rows again', async () => {
    const t = new KernelLikeTarget()
    t.failing.set(3, 'keycloak_failed')
    const first = await applyImport(report(), roles(), t, report().sha256)
    expect(first.counts.created).toBe(3)
    expect(first.projection).toEqual({ projected: 2, failed: [{ row: 3, code: 'keycloak_failed' }] })
    expect(t.members.size).toBe(3)
    // the rerun creates nothing, mails nothing, and settles every placed row again
    t.failing.clear()
    const second = await applyImport(report(), roles(), t, report().sha256)
    expect(second.counts).toMatchObject({ created: 0, unchanged: 3, accounts_created: 0, invites_sent: 0 })
    expect(t.settled[1]!.map((p) => p.row)).toEqual([2, 3, 4])
    expect(second.projection).toEqual({ projected: 3, failed: [] })
  })

  it('a refused list (role_changed) settles nothing and writes nothing', async () => {
    const t = new KernelLikeTarget()
    t.members.set('b-assembly|u-ada', { membershipType: 'unelected', voting: false })
    t.preexisting('ada@x.example', 'u-ada')
    const r = await applyImport(report(), roles(), t, report().sha256)
    expect(r.status).toBe('rejected')
    expect(t.settled).toEqual([])
    expect(t.calls.filter((c) => c.startsWith('member:'))).toEqual([])
  })
})

describe('the roster moved away under the run', () => {
  it('is reported by its own code, not as a failed membership', async () => {
    const t = new FakeTarget()
    t.addMembership = async () => {
      // what the kernel store throws when the roster source is no longer the one it was chosen for
      throw Object.assign(new Error('the roster source is no longer the kernel model'), { name: 'RosterSourceChanged' })
    }
    await expect(applyImport(report(), roles(), t, report().sha256)).rejects.toMatchObject({ row: 2, code: 'roster_source_changed', message: 'row 2: roster_source_changed' })
  })
})
