// The bundle editor: start empty or from a vendor template, then pick rights; a right the bundle already holds but this editor
// does not offer stays in the bundle unless the person takes it out.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { BUNDLES } from '@gremion/rights'
import BundleEditor from './BundleEditor.svelte'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))

const right = (key: string) => ({ key, labelDe: `DE ${key}`, labelEn: `EN ${key}`, privileged: false, notYetActive: false, module: 'kernel' })
const OFFERED = ['gov.meeting.chair', 'gov.nonpublic.read', 'idt.protocol.write', 'idt.members.view'].map(right)

const mount = (props: Record<string, unknown> = {}) => {
  const onchange = vi.fn()
  const r = render(BundleEditor, { props: { rights: OFFERED as never, selected: [], onchange, templates: true, ...props } })
  return { onchange, ...r }
}

afterEach(() => cleanup())

describe('BundleEditor', () => {
  it('offers to start empty or from chair, protocol taker and marketing, and no other template', () => {
    mount()
    const names = screen.getAllByRole('radio').map((r) => (r.closest('label')!.textContent ?? '').trim())
    expect(names).toEqual(['Leer beginnen', 'Vorsitz', 'Protokollführung', 'Öffentlichkeitsarbeit'])
  })

  it('a template selects the rights of its bundle that are offered here', async () => {
    const { onchange } = mount()
    await fireEvent.click(screen.getByRole('radio', { name: 'Protokollführung' }))
    const expected = BUNDLES.protocol_taker.filter((k) => OFFERED.some((r) => r.key === k))
    expect(expected.length).toBeGreaterThan(0)
    expect(onchange).toHaveBeenLastCalledWith(expected)
    await fireEvent.click(screen.getByRole('radio', { name: 'Leer beginnen' }))
    expect(onchange).toHaveBeenLastCalledWith([])
  })

  it('shows no template choice for an existing bundle', () => {
    mount({ templates: false })
    expect(screen.queryAllByRole('radio')).toEqual([])
  })

  it('keeps a right of the bundle that is not offered, names it, and removes it only when unticked', async () => {
    const { onchange } = mount({ templates: false, current: ['files.use', 'idt.members.view'], selected: ['files.use', 'idt.members.view'] })
    const kept = screen.getByRole('checkbox', { name: 'Dateien nutzen' }) as HTMLInputElement
    expect(kept.checked).toBe(true)
    await fireEvent.click(screen.getByRole('checkbox', { name: /DE gov\.meeting\.chair/ }))
    expect(onchange).toHaveBeenLastCalledWith(['files.use', 'idt.members.view', 'gov.meeting.chair'])
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Dateien nutzen' }))
    expect(onchange.mock.lastCall![0]).not.toContain('files.use')
  })

  it('a right the catalogue does not know reads as unknown, never as its key', () => {
    mount({ templates: false, current: ['zzz.not.known'], selected: ['zzz.not.known'] })
    expect(screen.getByRole('checkbox', { name: 'Unbekanntes Recht' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('zzz.not.known')
  })
})
