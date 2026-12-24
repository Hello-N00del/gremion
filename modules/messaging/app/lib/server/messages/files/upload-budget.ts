// How many uploads the process takes at once. The upload route holds a file up to three times (the form, a
// copy and the request to the chat server) in a container of 1 GiB. In memory, for this process alone.

const PER_PERSON = 3
const ALL_BYTES = 120_000_000

const running = new Map<string, number>()
let announced = 0

/** A place for one upload of `bytes` announced bytes, or null when there is none. The answer gives the place
 *  back; calling it again does nothing. */
export function takeUploadPlace(person: string, bytes: number): (() => void) | null {
  const own = running.get(person) ?? 0
  if (own >= PER_PERSON || announced + bytes > ALL_BYTES) return null
  running.set(person, own + 1)
  announced += bytes

  let held = true
  return () => {
    if (!held) return
    held = false
    announced -= bytes
    const left = running.get(person)! - 1
    if (left > 0) running.set(person, left)
    else running.delete(person)
  }
}
