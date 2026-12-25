// A chosen photo is drawn again before it is uploaded: its size, its type, its name, and what is left as it is.
// The canvas and the decoder are stand-ins here; the browser test of the page draws with the real ones.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareMedia } from './shrink-photo'

interface Drawn {
  width: number
  height: number
  asked: string
  quality: number | undefined
}
let drawings: Drawn[] = []
let decoded: unknown[][] = []
let closed = 0
/** The canvases that were written from. */
let canvases: HTMLCanvasElement[] = []
let picture = { width: 4000, height: 3000 }
/** What the browser can write; a type outside it comes back as PNG, as a canvas does. */
let writable = ['image/jpeg', 'image/webp', 'image/png']

beforeEach(() => {
  drawings = []
  decoded = []
  closed = 0
  canvases = []
  picture = { width: 4000, height: 3000 }
  writable = ['image/jpeg', 'image/webp', 'image/png']
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async (...args: unknown[]) => {
      decoded.push(args)
      return { ...picture, close: () => void closed++ }
    }),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => ({ drawImage: () => {} }) as unknown as CanvasRenderingContext2D as never,
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done, type, quality) {
    canvases.push(this)
    drawings.push({ width: this.width, height: this.height, asked: type!, quality: quality as number | undefined })
    done(new Blob(['drawn'], { type: writable.includes(type!) ? type! : 'image/png' }))
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const JPEG = [0xff, 0xd8, 0xff, 0xe1]
const photo = (name: string, type: string, head: number[] = JPEG) => new File([new Uint8Array(head)], name, { type })

describe('a chosen photo is drawn again', () => {
  it('has at most 2560 px on its longer side, wide or tall', async () => {
    const wide = await prepareMedia(photo('a.jpg', 'image/jpeg'))
    picture = { width: 3000, height: 6000 }
    const tall = await prepareMedia(photo('b.jpg', 'image/jpeg'))

    expect([wide!.width, wide!.height]).toEqual([2560, 1920])
    expect([tall!.width, tall!.height]).toEqual([1280, 2560])
    expect(drawings.map((d) => [d.width, d.height])).toEqual([[2560, 1920], [1280, 2560]])
  })

  it('is never enlarged, and a small one is drawn again too', async () => {
    picture = { width: 800, height: 600 }

    const small = await prepareMedia(photo('a.jpg', 'image/jpeg'))

    expect([small!.width, small!.height]).toEqual([800, 600])
    expect(drawings).toHaveLength(1)
    expect(await small!.file.text()).toBe('drawn')
  })

  it('is decoded the right way up, and the picture is released', async () => {
    const chosen = photo('a.jpg', 'image/jpeg')

    await prepareMedia(chosen)

    expect(decoded).toEqual([[chosen, { imageOrientation: 'from-image' }]])
    expect(closed).toBe(1)
  })

  // A browser may keep the memory of a canvas long after its last use and limits the sum of all.
  it('gives the memory of its canvas back', async () => {
    await prepareMedia(photo('a.jpg', 'image/jpeg'))

    expect(drawings.map((d) => [d.width, d.height])).toEqual([[2560, 1920]])
    expect(canvases.map((c) => [c.width, c.height])).toEqual([[0, 0]])
  })

  it('gives it back also when the picture cannot be written', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done) {
      canvases.push(this)
      done(null)
    })

    expect(await prepareMedia(photo('a.jpg', 'image/jpeg'))).toBeNull()

    expect(canvases.map((c) => [c.width, c.height])).toEqual([[0, 0]])
  })

  it('stays JPEG, with quality 0.85, and keeps its name', async () => {
    const out = await prepareMedia(photo('Sommer.Fest.jpeg', 'image/jpeg'))

    expect(drawings[0]).toMatchObject({ asked: 'image/jpeg', quality: 0.85 })
    expect([out!.file.type, out!.file.name]).toEqual(['image/jpeg', 'Sommer.Fest.jpeg'])
  })

  it.each([
    ['plan.png', 'image/png'],
    ['plan.webp', 'image/webp'],
    ['plan.avif', 'image/avif'],
  ])('writes %s as WebP, with the ending to match', async (name, type) => {
    const out = await prepareMedia(photo(name, type, [1, 2, 3, 4]))

    expect(drawings[0]!.asked).toBe('image/webp')
    expect([out!.file.type, out!.file.name]).toEqual(['image/webp', 'plan.webp'])
  })

  it('takes PNG, by the type of the result, where the browser cannot write WebP', async () => {
    writable = ['image/jpeg', 'image/png']

    const out = await prepareMedia(photo('plan.avif', 'image/avif', [1, 2, 3, 4]))

    expect([out!.file.type, out!.file.name]).toEqual(['image/png', 'plan.png'])
  })

  it('gives a name without an ending one, and writes a JPEG ending for a JPEG', async () => {
    expect((await prepareMedia(photo('scan', 'image/jpeg')))!.file.name).toBe('scan.jpg')
    expect((await prepareMedia(photo('scan.PNG', 'image/jpeg')))!.file.name).toBe('scan.jpg')
  })

  it('is not handed on when it cannot be decoded', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      throw new DOMException('not an image', 'InvalidStateError')
    }))

    expect(await prepareMedia(photo('IMG_1.HEIC', 'image/heic', [0, 0, 0, 24]))).toBeNull()
  })

  it('is not handed on when it cannot be written', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(null))

    expect(await prepareMedia(photo('a.jpg', 'image/jpeg'))).toBeNull()
    expect(closed).toBe(1)
  })

  it('is not handed on when the chosen file cannot be read any more', async () => {
    const chosen = photo('a.jpg', 'image/jpeg')
    Object.defineProperty(chosen, 'slice', {
      value: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }),
    })

    expect(await prepareMedia(chosen)).toBeNull()
  })

  it('is drawn when its name and type say GIF and its bytes do not', async () => {
    await prepareMedia(photo('meme.gif', 'image/gif', JPEG))

    expect(drawings).toHaveLength(1)
  })
})

describe('what is sent as it is', () => {
  const GIF = Array.from(new TextEncoder().encode('GIF89a'))

  it('a GIF, with the size an img element reports for it', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:gif', revokeObjectURL: () => {} }))
    const decode = vi.fn(async function (this: HTMLImageElement) {
      Object.defineProperties(this, { naturalWidth: { value: 320 }, naturalHeight: { value: 200 } })
    })
    Object.assign(HTMLImageElement.prototype, { decode })
    const chosen = photo('wave.gif', 'image/gif', GIF)

    const out = await prepareMedia(chosen)

    expect(out).toEqual({ file: chosen, width: 320, height: 200 })
    expect(drawings).toHaveLength(0)
    delete (HTMLImageElement.prototype as { decode?: unknown }).decode
  })

  it('a GIF whose size cannot be read, without a size', async () => {
    const chosen = photo('wave.gif', 'image/gif', GIF)

    expect(await prepareMedia(chosen)).toEqual({ file: chosen })
    expect(drawings).toHaveLength(0)
  })

  it('a video', async () => {
    const chosen = photo('clip.mov', 'video/quicktime', [0, 0, 0, 20])

    expect(await prepareMedia(chosen)).toEqual({ file: chosen })
    expect(decoded).toHaveLength(0)
  })
})
