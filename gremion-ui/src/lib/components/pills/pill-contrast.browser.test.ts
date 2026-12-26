// Every tone of a pill reads at 4.5:1 on its own background, in each appearance mode of the app, measured in Chromium.
import '../../../app.css'
import { afterEach, describe, expect, test } from 'vitest'
import { COLOUR_MODES, renderedContrast } from '$lib/test/rendered-contrast'

// The pill without a tone, and the tones of Pill.svelte.
const TONES = ['', 'pill-accent', 'pill-success', 'pill-warn', 'pill-danger']

afterEach(() => {
  document.documentElement.className = ''
  document.body.replaceChildren()
})

describe('pill contrast', () => {
  test.each(COLOUR_MODES)('every tone reads at 4.5:1, root classes "%s"', (mode) => {
    document.documentElement.className = mode
    for (const tone of TONES) {
      const pill = document.createElement('span')
      pill.className = `pill ${tone}`
      pill.textContent = 'Angenommen'
      document.body.append(pill)
      expect.soft(renderedContrast(pill), tone || 'no tone').toBeGreaterThanOrEqual(4.5)
    }
  })
})
