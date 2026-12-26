import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'

// The preview before publishing shows the text through a copy of the portal's own filter. The two
// files must hold the same code, or the preview shows something else than the portal.
import '$lib/server/security/html-sanitize'
import { sanitizeHtml } from './portal-sanitize'

/** The code of a file without the comment lines at its top. */
function codeOf(path: string): string {
  const text = readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
  return text.slice(text.indexOf('import ')).trim()
}

describe('the copy of the portal filter', () => {
  it('holds the same code as the portal', () => {
    expect(codeOf('./portal-sanitize.ts')).toBe(codeOf('../../../../../gremion-public/src/lib/sanitize.ts'))
  })

  it('drops images from elsewhere and keeps own ones, also beside the app filter in one process', () => {
    const out = sanitizeHtml('<p>a</p><img src="//images.example.org/x.png"><img src="/own.png">')
    expect(out).not.toContain('images.example.org')
    expect(out).toContain('src="/own.png"')
  })
})
