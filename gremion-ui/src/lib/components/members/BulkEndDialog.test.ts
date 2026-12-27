// Ending offices in bulk: the holders are picked, one written reason is asked for all of them, the number of offices is named in the question and on the
// button, and the whole list goes in one request.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
import BulkEndDialog from './BulkEndDialog.svelte'

type Call = { url: string; method: string; body: any }
let calls: Call[] = []
let answer: { status: number; body: unknown }
const onDone = vi.fn()
const onStepUp = vi.fn()

const holders = (n: number) => Array.from({ length: n }, (_, i) => ({ tenureId: `t${i + 1}`, office: `Amt ${i + 1}`, name: `Person ${i + 1}` }))
const mount = (props: Record<string, unknown> = {}) => render(BulkEndDialog, { props: { holders: holders(13), onClose: () => {}, onDone, onStepUp, ...props } as never })
const submit = () => screen.getByRole('button', { name: /(Amt|Ämter) beenden$/ }) as HTMLButtonElement
const selectAll = () => fireEvent.click(screen.getByLabelText('Alle auswählen'))
const reason = (text: string) => fireEvent.input(screen.getByLabelText('Grund (Pflicht)'), { target: { value: text } })
const kind = (value: string) => fireEvent.change(screen.getByLabelText('Grundlage'), { target: { value } })
const date = (text: string) => fireEvent.input(screen.getByLabelText('Enddatum'), { target: { value: text } })

beforeEach(() => {
  calls = []
  answer = { status: 200, body: { success: true, data: { tenures: [] } } }
  onDone.mockClear()
  onStepUp.mockClear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null })
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('BulkEndDialog', () => {
  it('posts all selected holders in one request with the end date and the one reason, and names their number', async () => {
    mount()
    await selectAll()
    expect(submit().textContent?.trim()).toBe('13 Ämter beenden')
    expect(screen.getByRole('dialog').textContent).toContain('Willst du diese 13 Ämter beenden?')
    await date('31.03.2031')
    await kind('decision')
    await reason('  Ende der Wahlperiode ')
    await fireEvent.click(submit())
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({
      url: '/api/rights/tenures/end-bulk',
      method: 'POST',
      body: { tenureIds: holders(13).map((h) => h.tenureId), endedOn: '2031-03-31', basis: { kind: 'decision', note: 'Ende der Wahlperiode' } },
    })
  })

  it('an end of today takes effect at once', async () => {
    mount({ holders: holders(2), preselected: ['t2'] })
    expect(submit().textContent?.trim()).toBe('1 Amt beenden')
    await kind('paper')
    await reason('Rücktritt')
    await fireEvent.click(submit())
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]!.body).toEqual({ tenureIds: ['t2'], now: true, basis: { kind: 'paper', note: 'Rücktritt' } })
  })

  it('cannot be sent without a holder, a basis or a reason; the reason is counted', async () => {
    mount()
    expect(submit().disabled).toBe(true)
    await selectAll()
    expect(submit().disabled).toBe(true)
    await kind('decision')
    expect(submit().disabled).toBe(true)
    await reason('   ')
    expect(submit().disabled).toBe(true)
    await reason('Ende')
    expect(screen.getByRole('dialog').textContent).toContain('4 von 500 Zeichen')
    expect(submit().disabled).toBe(false)
  })

  it('takes at most 200 offices at a time', async () => {
    mount({ holders: holders(201) })
    await selectAll()
    await kind('decision')
    await reason('Ende')
    expect(submit().disabled).toBe(true)
    expect(screen.getByRole('dialog').textContent).toContain('Höchstens 200')
  })

  it('a refusal is shown in words and the dialog keeps what was typed', async () => {
    answer = { status: 422, body: { success: false, code: 'reason_required', error: 'x' } }
    mount({ preselected: ['t1'] })
    await kind('decision')
    await reason('Ende')
    await fireEvent.click(submit())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Schreib einen Grund auf'))
    expect(onDone).not.toHaveBeenCalled()
    expect((screen.getByLabelText('Grund (Pflicht)') as HTMLTextAreaElement).value).toBe('Ende')
  })

  it('a missing fresh login hands the typed input to the page; back without it, the dialog says so instead', async () => {
    answer = { status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } }
    const view = mount({ preselected: ['t1'] })
    await kind('decision')
    await reason('Ende')
    await fireEvent.click(submit())
    await waitFor(() => expect(onStepUp).toHaveBeenCalledTimes(1))
    expect(onStepUp.mock.calls[0]![0]).toMatchObject({ tenureIds: ['t1'], basis: { kind: 'decision', note: 'Ende' } })
    view.unmount()
    mount({ initial: onStepUp.mock.calls[0]![0], cameBack: true })
    expect((screen.getByLabelText('Grund (Pflicht)') as HTMLTextAreaElement).value).toBe('Ende')
    await fireEvent.click(submit())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('nicht angekommen'))
    expect(onStepUp).toHaveBeenCalledTimes(1)
  })
})

describe('BulkEndDialog: sign in again', () => {
  it('hands what was typed and the trip to the sign-in confirmation on', async () => {
    answer = { status: 403, body: { code: 'SIGN_IN_AGAIN' } }
    mount({ holders: holders(2), preselected: ['t2'] })
    await kind('paper')
    await reason('Rücktritt')
    await fireEvent.click(submit())
    await waitFor(() => expect(onStepUp).toHaveBeenCalledWith(expect.objectContaining({ tenureIds: ['t2'] }), 'confirm'))
    expect(onDone).not.toHaveBeenCalled()
  })
})
