// What becomes of a file chosen as "Photo or video" before it is uploaded. A photo is drawn again on a canvas,
// with at most 2560 px on its longer side. The drawing also removes the place and every other piece of data the
// camera wrote into the file, which is why small pictures are drawn again too. A video is sent as it is, and so
// is a GIF, which drawing would stop from moving.

const MAX_SIDE = 2560
const QUALITY = 0.85

export interface PreparedMedia {
  file: File
  /** The size of the picture in pixels, where it is known. */
  width?: number
  height?: number
}

/** By its bytes: a file only named like a GIF is drawn like any photo. */
async function isGif(file: File): Promise<boolean> {
  const head = String.fromCharCode(...new Uint8Array(await file.slice(0, 6).arrayBuffer()))
  return head === 'GIF87a' || head === 'GIF89a'
}

/** The size an img element reports, or none. */
async function reportedSize(file: File): Promise<{ width?: number; height?: number }> {
  let url: string | undefined
  try {
    url = URL.createObjectURL(file)
    const image = new Image()
    image.src = url
    await image.decode()
    const { naturalWidth: width, naturalHeight: height } = image
    return width && height ? { width, height } : {}
  } catch {
    return {}
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}

/** The photo drawn again, or null when this browser cannot read or write it. */
async function draw(file: File): Promise<PreparedMedia | null> {
  let bitmap: ImageBitmap | undefined
  let canvas: HTMLCanvasElement | undefined
  try {
    // Turned the way the camera data says, which the drawn file no longer holds.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const paint = canvas.getContext('2d')!
    paint.imageSmoothingQuality = 'high'
    paint.drawImage(bitmap, 0, 0, width, height)
    const wanted = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp'
    const blob = await new Promise<Blob | null>((done) => canvas!.toBlob(done, wanted, QUALITY))
    if (!blob) return null
    // By the type of the result: a browser that cannot write what was asked for writes PNG.
    return { file: new File([blob], renamed(file.name, blob.type), { type: blob.type }), width, height }
  } catch {
    return null
  } finally {
    bitmap?.close()
    // Its memory at once: a browser may keep that of a dropped canvas, and limits the sum of all.
    if (canvas) canvas.width = canvas.height = 0
  }
}

/** The name with its stem kept and the ending of the drawn file. */
function renamed(name: string, type: string): string {
  if (type === 'image/jpeg' && /\.jpe?g$/i.test(name)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  return `${stem}.${type === 'image/jpeg' ? 'jpg' : type.slice('image/'.length)}`
}

/** What is uploaded for a chosen photo or video; null for a photo that cannot be drawn, which is never sent as
 *  it is from here. */
export async function prepareMedia(file: File): Promise<PreparedMedia | null> {
  if (file.type.startsWith('video/')) return { file }
  const gif = await isGif(file).catch(() => null)
  // A file that was moved or deleted since it was chosen.
  if (gif === null) return null
  if (gif) return { file, ...(await reportedSize(file)) }
  return draw(file)
}
