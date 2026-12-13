import { describe, expect, it } from 'vitest'
import { folderTitle } from './folder-title'

describe('folderTitle', () => {
  it('is the last segment of the path', () => {
    expect(folderTitle('docs/[Archiv] Ordner')).toBe('[Archiv] Ordner')
    expect(folderTitle('a/b/Übersicht Süd')).toBe('Übersicht Süd')
  })

  it("names a unit's own folder by the unit, not by its id", () => {
    const names = { '0192f0c4-1111-7000-8000-000000000001': 'Vorstand' }
    expect(folderTitle('0192f0c4-1111-7000-8000-000000000001', names)).toBe('Vorstand')
  })

  it('a folder below a unit is named by itself', () => {
    const names = { '0192f0c4-1111-7000-8000-000000000001': 'Vorstand' }
    expect(folderTitle('0192f0c4-1111-7000-8000-000000000001/Protokolle', names)).toBe('Protokolle')
  })

  it('the top level has no folder name', () => {
    expect(folderTitle('')).toBe('')
    expect(folderTitle('/')).toBe('')
  })
})
