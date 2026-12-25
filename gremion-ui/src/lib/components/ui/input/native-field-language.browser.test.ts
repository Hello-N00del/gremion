/**
 * The control of the two language runs (vite.config.ts): a native date and time field is drawn in the browser's
 * language. The run named `en` must show the 12-hour clock and every other run the 24-hour one, or the layout
 * checks of the same run measure the wrong field.
 */
import { expect, inject, test } from 'vitest'

declare module 'vitest' {
  interface ProvidedContext {
    browserLanguage: 'de' | 'en'
  }
}

/** The width a native field takes for its value. */
function widthOf(type: 'date' | 'time', value: string): number {
  const field = document.createElement('input')
  field.type = type
  field.value = value
  field.style.cssText = 'width: max-content; font: 16px sans-serif'
  document.body.append(field)
  const width = field.getBoundingClientRect().width
  field.remove()
  return width
}

test('the native fields of this run are drawn in its browser language', () => {
  // With AM and PM the time field is about four fifths of the date field, without them under three fifths.
  const ratio = widthOf('time', '20:30') / widthOf('date', '2026-12-24')
  expect(ratio > 0.68, `time field ${ratio.toFixed(2)} of the date field: a 12-hour clock`).toBe(inject('browserLanguage') === 'en')
})
