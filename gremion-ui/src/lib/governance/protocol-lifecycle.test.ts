import { describe, it, expect } from 'vitest'
import { canDeleteDraft, canWithdrawSubmission, LIFECYCLE_MESSAGES } from './protocol-lifecycle'

const subject = (status: 'draft' | 'submitted' | 'published', over: Record<string, string | null> = {}) => ({
  status, created_by: 'author', submitted_by: status === 'draft' ? null : 'submitter', ...over,
})
const as = (userId: string, isAdmin = false) => ({ userId, isAdmin })

describe('canDeleteDraft', () => {
  it('lets an admin and the author delete a draft', () => {
    expect(canDeleteDraft(subject('draft'), as('someone', true))).toEqual({ ok: true })
    expect(canDeleteDraft(subject('draft'), as('author'))).toEqual({ ok: true })
  })

  it('refuses everybody else, with the eligibility answer before any word about the state', () => {
    for (const status of ['draft', 'submitted', 'published'] as const) {
      expect(canDeleteDraft(subject(status), as('stranger'))).toEqual({
        ok: false, reason: 'not-allowed', message: LIFECYCLE_MESSAGES.deleteNotAllowed,
      })
    }
  })

  it('never lets anyone delete a published protocol, and not a submitted one either', () => {
    expect(canDeleteDraft(subject('published'), as('author', true))).toMatchObject({ ok: false, reason: 'published' })
    expect(canDeleteDraft(subject('submitted'), as('author', true))).toMatchObject({ ok: false, reason: 'wrong-state' })
  })

  it('treats a protocol without a recorded author as nobody own', () => {
    expect(canDeleteDraft(subject('draft', { created_by: null }), as('author'))).toMatchObject({ ok: false })
  })
})

describe('canWithdrawSubmission', () => {
  it('lets the submitter and an admin withdraw a submitted protocol', () => {
    expect(canWithdrawSubmission(subject('submitted'), as('submitter'))).toEqual({ ok: true })
    expect(canWithdrawSubmission(subject('submitted'), as('admin2', true))).toEqual({ ok: true })
  })

  it('refuses a different member, and the author when somebody else submitted', () => {
    for (const who of ['member', 'author']) {
      expect(canWithdrawSubmission(subject('submitted'), as(who))).toEqual({
        ok: false, reason: 'not-allowed', message: LIFECYCLE_MESSAGES.withdrawNotAllowed,
      })
    }
  })

  it('leaves a protocol submitted before the submitter was recorded to the admins', () => {
    const legacy = subject('submitted', { submitted_by: null })
    expect(canWithdrawSubmission(legacy, as('author'))).toMatchObject({ ok: false, reason: 'not-allowed' })
    expect(canWithdrawSubmission(legacy, as('admin', true))).toEqual({ ok: true })
  })

  it('only a submitted protocol can be withdrawn', () => {
    expect(canWithdrawSubmission(subject('draft'), as('admin', true))).toMatchObject({ ok: false, reason: 'wrong-state' })
    expect(canWithdrawSubmission(subject('published'), as('admin', true))).toMatchObject({ ok: false, reason: 'published' })
  })
})
