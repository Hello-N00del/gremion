import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import QuestionThread from './QuestionThread.svelte'
import source from './QuestionThread.svelte?raw'
import { phoneRuleViolations } from './phone-rules'

vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))

const text = de as Record<string, string>
const Q1 = '0192f0c4-0000-7000-8000-0000000000d1'
const q = (over: Record<string, unknown> = {}) => ({ id: Q1, askedBy: 'bob', question: 'Wo liegt der Schlüssel?', answeredBy: null, answer: null, createdAt: '2027-03-01T10:00:00.000Z', answeredAt: null, ...over })
const people = { alice: 'Alice Example', bob: 'Bob Example' }

afterEach(cleanup)

describe('QuestionThread', () => {
  it('shows a question with who asked and that nobody answered yet', () => {
    render(QuestionThread, { questions: [q()], people, canAsk: false, canAnswer: false })
    expect(screen.getByText('Wo liegt der Schlüssel?')).toBeTruthy()
    expect(screen.getByText(/Bob Example/)).toBeTruthy()
    expect(screen.getByText(text['handover.event.questions.unanswered']!)).toBeTruthy()
  })

  it('shows the answer and who gave it', () => {
    render(QuestionThread, { questions: [q({ answer: 'Im Büro, Schrank 3.', answeredBy: 'alice', answeredAt: '2027-03-02T10:00:00.000Z' })], people, canAsk: false, canAnswer: true })
    expect(screen.getByText('Im Büro, Schrank 3.')).toBeTruthy()
    expect(screen.getByText(text['handover.event.questions.answeredBy']!.replace('{name}', 'Alice Example'))).toBeTruthy()
    expect(screen.queryByRole('button', { name: text['handover.event.questions.reply']! })).toBeNull()
  })

  it('the outgoing person gets an answer form for an open question that posts its id', () => {
    const { container } = render(QuestionThread, { questions: [q()], people, canAsk: false, canAnswer: true })
    const form = container.querySelector('form[action="?/answer"]')!
    expect((form.querySelector('input[name=questionId]') as HTMLInputElement).value).toBe(Q1)
    expect(form.querySelector('textarea[name=answer]')).not.toBeNull()
    expect(screen.getByRole('button', { name: text['handover.event.questions.reply']! })).toBeTruthy()
  })

  it('the incoming person gets the form to ask, others do not', () => {
    const { container } = render(QuestionThread, { questions: [], people, canAsk: true, canAnswer: false })
    expect(container.querySelector('form[action="?/ask"] textarea[name=question]')).not.toBeNull()
    cleanup()
    const other = render(QuestionThread, { questions: [], people, canAsk: false, canAnswer: false })
    expect(other.container.querySelector('form')).toBeNull()
    expect(screen.getByText(text['handover.event.questions.none']!)).toBeTruthy()
  })

  it('a long unbroken word stays inside the box', () => {
    render(QuestionThread, { questions: [q({ question: 'Donaudampfschifffahrts'.repeat(12) })], people, canAsk: false, canAnswer: false })
    expect(source).toMatch(/overflow-wrap:\s*anywhere/)
  })

  it('shows a refusal as its message', () => {
    render(QuestionThread, { questions: [], people, canAsk: true, canAnswer: false, error: 'question_required' })
    expect(screen.getByRole('alert').textContent).toBe(text['handover.error.question_required'])
  })

  it('buttons are touch targets, fields have a 16 px font', () => {
    const { container } = render(QuestionThread, { questions: [q()], people, canAsk: true, canAnswer: true })
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
