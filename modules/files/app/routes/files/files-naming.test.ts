// One name for the area and no product names in what a member reads on the files pages:
// the rail entry, the page title, the first crumb all say "Dokumente"; an open folder is titled by
// the folder; the kicker, the subtitle and the editing card name no vendor.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import de from '$lib/i18n/messages/de.json'
import en from '$lib/i18n/messages/en.json'

const here = dirname(fileURLToPath(import.meta.url))
const source = (rel: string) => readFileSync(join(here, rel), 'utf8')

const VENDORS = /nextcloud|collabora|matrix|keycloak|richdocuments/i

describe('files pages: copy', () => {
  it('no files.* message in German or English names a vendor', () => {
    for (const [lang, catalogue] of [['de', de], ['en', en]] as const) {
      const named = Object.entries(catalogue as Record<string, string>)
        .filter(([key, value]) => key.startsWith('files.') && VENDORS.test(value))
        .map(([key]) => `${lang}:${key}`)
      expect(named).toEqual([])
    }
  })

  it('the page head uses the area name from the navigation, a neutral kicker and the editing card keys', () => {
    const page = source('+page.svelte')
    expect(page).toContain("<PageTitle title={$t('nav.item.documents')} />")
    expect(page).toContain("<h1 class=\"page-title\">{$t('nav.item.documents')}</h1>")
    expect(page).toContain("$t('files.kicker')")
    expect(page).toContain("$t('files.editTogetherTitle')")
    expect(page).toContain("$t('files.editTogetherBody')")
    expect(page).not.toMatch(/Sitzungsunterlagen|files\.meetingDocuments|files\.documentsNextcloud/)
  })

  it('the area name is "Dokumente" in German, and the folder page is titled by the folder', () => {
    expect(de['nav.item.documents']).toBe('Dokumente')
    const folderPage = source('[...path]/+page.svelte')
    expect(folderPage).toContain('folderTitle(')
    expect(folderPage).toContain('<PageTitle {title} />')
    expect(folderPage).not.toContain("$t('nav.files')")
  })
})
