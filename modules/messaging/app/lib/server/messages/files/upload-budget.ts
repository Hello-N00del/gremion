// How many uploads the process takes at once. While it handles an upload, the upload route holds the file about
// four times (measured: the body as it arrives, the form, a copy and the request to the chat server), in a
// container of 1 GiB. In memory, for this process alone.

const PER_PERSON = 3
const ALL_BYTES = 120_000_000
// The share of one customer while another uploads too, so that one does not keep the others out: three of the
// largest fit in it, and two beside it. A customer that uploads alone has all of ALL_BYTES.
const CUSTOMER_BYTES = 78_000_000
// A customer counts as uploading this long after it last asked for a place, refused or not. No upload takes as
// long.
const ASKED_MS = 10 * 60 * 1000

const running = new Map<string, number>()
let announced = 0
const announcedBy = new Map<string, number>()
const askedAt = new Map<string, number>()

/** A place for one upload of `bytes` announced bytes, or null when there is none. The answer gives the place
 *  back; calling it again does nothing. */
export function takeUploadPlace(customer: string, person: string, bytes: number): (() => void) | null {
  const now = Date.now()
  askedAt.set(customer, now)
  const alone = [...askedAt].every(([other, at]) => other === customer || now - at >= ASKED_MS)
  const share = alone ? ALL_BYTES : CUSTOMER_BYTES
  const key = `${customer}|${person}`
  const own = running.get(key) ?? 0
  const shared = announcedBy.get(customer) ?? 0
  if (own >= PER_PERSON || shared + bytes > share || announced + bytes > ALL_BYTES) return null
  running.set(key, own + 1)
  announcedBy.set(customer, shared + bytes)
  announced += bytes

  let held = true
  return () => {
    if (!held) return
    held = false
    announced -= bytes
    // A customer is one of a few, so its entry stays.
    announcedBy.set(customer, announcedBy.get(customer)! - bytes)
    const left = running.get(key)! - 1
    if (left > 0) running.set(key, left)
    else running.delete(key)
  }
}
