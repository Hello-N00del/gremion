// The "one answer for all ticked modules" button of "Neuer Mandant": which per-module fields it writes.
// The per-module fields are what the form submits, so a wrong write here is a wrong recorded decision.
import { describe, expect, it } from 'vitest'
import { copyDpia } from './dpia-copy'

const box = (value: string, checked = true, disabled = false) => ({ value, checked, disabled })

/** The per-module fields of a form, by name, with `filled` preset; empty otherwise. */
function formFields(ids: string[], filled: Record<string, string> = {}) {
  const map = new Map(ids.flatMap((id) => [`dpia_${id}`, `dpiaRef_${id}`]).map((name) => [name, { value: filled[name] ?? '' }]))
  return {
    field: (name: string) => map.get(name) ?? null,
    values: () => Object.fromEntries([...map].map(([name, f]) => [name, f.value])),
  }
}

describe('copyDpia', () => {
  it('fills all seven ticked modules in one go and no unticked one', () => {
    const ticked = ['board', 'calendar', 'content', 'publishing', 'votes', 'files', 'messaging']
    const form = formFields([...ticked, 'handover'])
    const result = copyDpia([...ticked.map((id) => box(id)), box('handover', false)], form.field, 'no', 'DPIA-2026-01')
    expect(result).toEqual({ filled: 7, kept: 0 })
    for (const id of ticked) {
      expect(form.values()[`dpia_${id}`]).toBe('no')
      expect(form.values()[`dpiaRef_${id}`]).toBe('DPIA-2026-01')
    }
    expect(form.values().dpia_handover).toBe('')
    expect(form.values().dpiaRef_handover).toBe('')
  })

  it('does not overwrite an entry, and leaves a module with only one of the two fields filled as it is', () => {
    const before = { dpia_board: 'yes', dpiaRef_board: 'B-1', dpia_votes: 'yes', dpiaRef_files: 'F-1' }
    const form = formFields(['board', 'votes', 'files', 'content'], before)
    const result = copyDpia(['board', 'votes', 'files', 'content'].map((id) => box(id)), form.field, 'no', 'ALL-1')
    expect(result).toEqual({ filled: 1, kept: 3 })
    expect(form.values()).toEqual({
      dpia_board: 'yes', dpiaRef_board: 'B-1',
      dpia_votes: 'yes', dpiaRef_votes: '',
      dpia_files: '', dpiaRef_files: 'F-1',
      dpia_content: 'no', dpiaRef_content: 'ALL-1',
    })
  })

  it('counts a reference of blanks only as empty', () => {
    const form = formFields(['board'], { dpiaRef_board: '   ' })
    expect(copyDpia([box('board')], form.field, 'yes', 'ALL-1')).toEqual({ filled: 1, kept: 0 })
    expect(form.values()).toEqual({ dpia_board: 'yes', dpiaRef_board: 'ALL-1' })
  })

  it('leaves a module that cannot be chosen alone, even if its box is ticked', () => {
    const form = formFields(['vault', 'board'])
    expect(copyDpia([box('vault', true, true), box('board')], form.field, 'no', 'ALL-1')).toEqual({ filled: 1, kept: 0 })
    expect(form.values()).toEqual({ dpia_vault: '', dpiaRef_vault: '', dpia_board: 'no', dpiaRef_board: 'ALL-1' })
  })

  it('skips a ticked module that has no fields', () => {
    const form = formFields(['board'])
    expect(copyDpia([box('gone'), box('board')], form.field, 'no', 'ALL-1')).toEqual({ filled: 1, kept: 0 })
  })

  it('writes nothing unless both the answer and the reference are given', () => {
    for (const [answer, reference] of [['', 'ALL-1'], ['no', ''], ['no', '   '], ['', '']] as const) {
      const form = formFields(['board'])
      expect(copyDpia([box('board')], form.field, answer, reference)).toBeNull()
      expect(form.values()).toEqual({ dpia_board: '', dpiaRef_board: '' })
    }
  })
})
