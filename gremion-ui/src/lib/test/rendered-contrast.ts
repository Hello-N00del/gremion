// For browser tests: the WCAG contrast of a text as it is drawn, its colour against the backgrounds under it. A canvas
// turns every CSS colour (oklch included) into the sRGB bytes on screen.

const canvas = document.createElement('canvas')
canvas.width = canvas.height = 1
const paint = canvas.getContext('2d', { willReadFrequently: true })!

/** The colours laid over each other on an empty pixel. */
function painted(layers: readonly string[]): Uint8ClampedArray {
  paint.clearRect(0, 0, 1, 1)
  for (const colour of layers) {
    // A canvas ignores a colour it cannot read and keeps the last one: this one would show up in every mode.
    paint.fillStyle = '#ff00ff'
    paint.fillStyle = colour
    paint.fillRect(0, 0, 1, 1)
  }
  return paint.getImageData(0, 0, 1, 1).data
}

/** The backgrounds under an element, outermost first, down from the nearest opaque one. */
function backgrounds(element: Element): string[] {
  const layers: string[] = []
  for (let el: Element | null = element; el; el = el.parentElement) {
    const style = getComputedStyle(el)
    if (style.opacity !== '1') throw new Error(`opacity on ${el.outerHTML.slice(0, 60)}: not measured here`)
    layers.unshift(style.backgroundColor)
    if (painted([style.backgroundColor])[3] === 255) return layers
  }
  throw new Error(`no opaque background under ${element.outerHTML.slice(0, 60)}`)
}

function luminance(pixel: Uint8ClampedArray): number {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const c = pixel[i]! / 255
    return sum + weight * (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  }, 0)
}

/** Contrast of the text of an element, or of one of its pseudo-elements. */
export function renderedContrast(element: Element, pseudo?: '::before'): number {
  const under = backgrounds(element)
  const [low, high] = [under, [...under, getComputedStyle(element, pseudo).color]]
    .map((layers) => luminance(painted(layers)))
    .sort((a, b) => a - b)
  return (high! + 0.05) / (low! + 0.05)
}

/** The appearance modes of the app, as the classes of the root element. */
export const COLOUR_MODES = ['', 'cb-rg', 'cb-by', 'dark', 'dark cb-rg', 'dark cb-by'] as const
