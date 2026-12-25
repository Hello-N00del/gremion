/** By its bytes: a file only named like a GIF is drawn like any photo, and one under another name is still a GIF. */
export async function isGif(file: File): Promise<boolean> {
  const head = String.fromCharCode(...new Uint8Array(await file.slice(0, 6).arrayBuffer()))
  return head === 'GIF87a' || head === 'GIF89a'
}
