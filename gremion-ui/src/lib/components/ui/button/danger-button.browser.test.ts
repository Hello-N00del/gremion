// The label of the global danger button (.btn-danger) reads at 4.5:1 while the pointer is on it, in each appearance
// mode of the app, measured in Chromium.
import '../../../../app.css'
import { userEvent } from 'vitest/browser'
import { afterEach, describe, expect, test } from 'vitest'
import { COLOUR_MODES, renderedContrast } from '$lib/test/rendered-contrast'

afterEach(async () => {
  await userEvent.unhover(document.body)
  document.documentElement.className = ''
  document.body.replaceChildren()
})

describe('danger button contrast', () => {
  test.each(COLOUR_MODES)('the hovered label reads at 4.5:1, root classes "%s"', async (mode) => {
    document.documentElement.className = mode
    const button = document.createElement('button')
    button.className = 'btn btn-danger'
    button.textContent = 'Archivieren'
    // The colours of the hover state itself, not a step of the fade towards them.
    button.style.transition = 'none'
    document.body.append(button)
    await userEvent.hover(button)
    expect(button.matches(':hover'), 'the pointer is on the button').toBe(true)
    expect(renderedContrast(button)).toBeGreaterThanOrEqual(4.5)
  })
})
