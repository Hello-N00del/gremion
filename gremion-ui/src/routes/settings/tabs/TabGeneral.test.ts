import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/svelte'
import TabGeneral from './TabGeneral.svelte'

const ORG = { name: 'Studierendenrat', domain: 'x.example.org', logo_path: null }

let fetchMock: ReturnType<typeof vi.fn>
const sent = () => JSON.parse(String((fetchMock.mock.calls[0]![1] as { body: string }).body)) as Record<string, unknown>

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const winter = () => screen.getByLabelText('Wintersemester beginnt im') as HTMLSelectElement
const summer = () => screen.getByLabelText('Sommersemester beginnt im') as HTMLSelectElement
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Speichern' }))

describe('TabGeneral — wording', () => {
  it('names the organisation block in German, not with the English word Branding', () => {
    const { container } = render(TabGeneral, { props: { org: ORG, termMonths: null } })
    expect(container.textContent).toContain('Name und Erscheinungsbild')
    expect(container.textContent).not.toContain('Branding')
  })
})

describe('TabGeneral — semester start months', () => {
  it('shows the stored months, and a save sends them with the name (the months are not dropped)', async () => {
    render(TabGeneral, { props: { org: ORG, termMonths: { winter: 10, summer: 4 } } })
    expect(winter().value).toBe('10')
    expect(summer().value).toBe('4')
    await save()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(sent().brand).toEqual({ term_months: { winter: 10, summer: 4 } })
    expect((sent().org as { name: string }).name).toBe('Studierendenrat')
  })

  it('a customer without months starts unset: a save sends no brand key, so it cannot invent months', async () => {
    render(TabGeneral, { props: { org: ORG, termMonths: null } })
    expect(winter().value).toBe('')
    expect(summer().value).toBe('')
    await save()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect('brand' in sent()).toBe(false)
  })

  it('choosing both months sends them', async () => {
    render(TabGeneral, { props: { org: ORG, termMonths: null } })
    await fireEvent.change(winter(), { target: { value: '9' } })
    await fireEvent.change(summer(), { target: { value: '3' } })
    await save()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(sent().brand).toEqual({ term_months: { winter: 9, summer: 3 } })
  })

  it('equal months, or only one of the two, is refused on the form and nothing is sent', async () => {
    render(TabGeneral, { props: { org: ORG, termMonths: { winter: 10, summer: 4 } } })
    await fireEvent.change(summer(), { target: { value: '10' } })
    await save()
    expect((await screen.findByRole('alert')).textContent).toMatch(/Semester/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('one month chosen without the other is refused', async () => {
    render(TabGeneral, { props: { org: ORG, termMonths: null } })
    await fireEvent.change(winter(), { target: { value: '10' } })
    await save()
    expect((await screen.findByRole('alert')).textContent).toMatch(/Semester/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('TabGeneral — a customer made by the panel has no long name, only the short one', () => {
  const NO_NAME = { name: '', domain: 'x.example.org', logo_path: null }
  const nameField = () => screen.getByLabelText('Name des Studierendenrats') as HTMLInputElement

  it('prefills the field with the short name and saves the semester months without renaming the customer', async () => {
    render(TabGeneral, { props: { org: NO_NAME, fallbackName: 'Beispielrat', termMonths: null } })
    expect(nameField().value).toBe('Beispielrat')
    await fireEvent.change(winter(), { target: { value: '9' } })
    await fireEvent.change(summer(), { target: { value: '3' } })
    await save()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sent().brand).toEqual({ term_months: { winter: 9, summer: 3 } })
    expect('name' in (sent().org as object)).toBe(false)
  })

  it('saves months when there is no name at all, and does not invent one', async () => {
    render(TabGeneral, { props: { org: NO_NAME, termMonths: null } })
    await fireEvent.change(winter(), { target: { value: '10' } })
    await fireEvent.change(summer(), { target: { value: '4' } })
    await save()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(screen.queryByRole('alert')).toBeNull()
    expect('name' in (sent().org as object)).toBe(false)
  })

  it('requires a name only once the person edits the field: emptying it is refused', async () => {
    render(TabGeneral, { props: { org: NO_NAME, fallbackName: 'Beispielrat', termMonths: null } })
    await fireEvent.input(nameField(), { target: { value: '   ' } })
    await save()
    expect((await screen.findByRole('alert')).textContent).toMatch(/Organisationsname/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a name the person types is sent', async () => {
    render(TabGeneral, { props: { org: NO_NAME, fallbackName: 'Beispielrat', termMonths: null } })
    await fireEvent.input(nameField(), { target: { value: ' Studierendenrat der Beispielhochschule ' } })
    await save()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect((sent().org as { name: string }).name).toBe('Studierendenrat der Beispielhochschule')
  })

  it('a stored name that is emptied is still refused', async () => {
    render(TabGeneral, { props: { org: ORG, termMonths: null } })
    await fireEvent.input(nameField(), { target: { value: '' } })
    await save()
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
