import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/svelte'

// TabAccessibility reads the current page for the language form's redirect target; a plain URL is
// all it needs.
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/settings/darstellung'), form: null } }))

import TabAccessibility from './TabAccessibility.svelte'

// The whole app addresses people with "du" (operator decision 2026-12-03). The Darstellung tab
// must not fall back to the formal "Sie" voice.

describe('Darstellung & Barrierefreiheit — du address', () => {
  const text = () => render(TabAccessibility).container.textContent ?? ''

  it('uses no formal Sie-forms anywhere on the tab', () => {
    const formal = /\b(Sie|Ihnen|Ihr|Ihre|Ihren|Ihrem|Ihrer|Ihres)\b/
    expect(text().match(formal)).toBeNull()
  })

  it('addresses the reader with du / dein', () => {
    const t = text()
    expect(t).toContain('deine Sehbedingungen')
    expect(t).toContain('deinem Gerät')
    expect(t).toContain('Wähle zwischen hellem und dunklem Modus.')
    expect(t).toContain('Reduziere Bewegungseffekte, wenn du empfindlich auf Animationen reagierst.')
  })
})
