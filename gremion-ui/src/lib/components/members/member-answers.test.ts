// What the member panels say about an answer of a write (user management): every warning of a done write is put into words, also one this layer has no
// sentence of its own for, and the refusals of the server come through in the server's sentence.
import { describe, expect, it } from 'vitest'
import { m } from '$lib/i18n/paraglide/messages.js'
import { answerText, warningTexts } from './member-answers'

const t = (key: string) => (m as unknown as Record<string, () => string>)[key]?.() ?? key

describe('warnings of a done write', () => {
  it.each(['groups_not_reconciled', 'answer_incomplete', 'after_write_failed', 'handles_incomplete'])('says %s in the sentence the server sent', (code) => {
    const sentence = t(`api.rights.${code}`)
    expect(warningTexts({ warnings: [{ code, error: sentence }] }, t)).toEqual([sentence])
  })

  it('says a warning that comes without a sentence in general words, never as its code and never not at all', () => {
    const said = warningTexts({ warnings: [{ code: 'something_new' }, { code: 'something_new', error: 'something_new' }] }, t)
    expect(said).toEqual([m['members.admin.detail.warning.other']()])
  })

  it('keeps its own sentence where it has one', () => {
    expect(warningTexts({ warnings: [{ code: 'audit_failed', error: 'x y' }] }, t)).toEqual([m['members.admin.detail.warning.audit_failed']()])
  })
})

describe('refusals that carry the server\'s sentence', () => {
  it.each([
    ['office_title_reserved', 422, m['api.rights.office_title_reserved']()],
    ['account_disabled_after_revoke', 409, m['api.invite.account_disabled_after_revoke']()],
  ])('%s is said in that sentence', (code, status, sentence) => {
    expect(answerText(status, { success: false, code, error: sentence }, t, 'fallback')).toBe(sentence)
  })
})
