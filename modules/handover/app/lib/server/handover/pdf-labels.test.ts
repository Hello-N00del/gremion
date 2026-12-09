// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { PDF_LABEL_PREFIXES } from './pdf'
import { pdfLabels } from './pdf-labels'

describe('pdfLabels', () => {
  const labels = pdfLabels()

  it('holds the texts of the PDF, the parties, the section types, the gap reasons and the module names, by their catalogue key', () => {
    expect(labels['handover.pdf.title']).toMatch(/\S/)
    expect(labels['handover.party.outgoing']).toMatch(/\S/)
    expect(labels['handover.section.contacts']).toMatch(/\S/)
    expect(labels['handover.gap.code.no_successor']).toMatch(/\S/)
    expect(labels['handover.track.module.board']).toMatch(/\S/)
    for (const key of Object.keys(labels)) expect(PDF_LABEL_PREFIXES.some((p) => key.startsWith(p)), key).toBe(true)
  })

  it('keeps a placeholder as a template for the layout to fill', () => {
    expect(labels['handover.pdf.page']).toMatch(/\{page\}.*\{total\}/)
    expect(labels['handover.pdf.retentionTrack']).toMatch(/\{row\}.*\{years\}.*\{anchor\}.*\{date\}.*\{until\}/)
    for (const value of Object.values(labels)) expect(value).not.toContain('undefined')
  })

  it('names the locale the dates are written in', () => {
    expect(labels['handover.pdf.locale']).toMatch(/^[a-z]{2}-[A-Z]{2}$/)
  })
})
