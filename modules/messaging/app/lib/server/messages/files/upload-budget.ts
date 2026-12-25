// How many uploads the process takes at once. The upload route holds a file up to three times (the form, a
// copy and the request to the chat server) in a container of 1 GiB. In memory, for this process alone.

const PER_PERSON = 3
const ALL_BYTES = 120_000_000
// The share of one customer, so that its uploads alone never take every place: three of the largest fit in it,
// and two beside it.
const CUSTOMER_BYTES = 78_000_000

const running = new Map<string, number>()
let announced = 0
const announcedBy = new Map<string, number>()

/** A place for one upload of `bytes` announced bytes, or null when there is none. The answer gives the place
 *  back; calling it again does nothing. */
export function takeUploadPlace(customer: string, person: string, bytes: number): (() => void) | null {
  const key = `${customer}|${person}`
  const own = running.get(key) ?? 0
  const shared = announcedBy.get(customer) ?? 0
  if (own >= PER_PERSON || shared + bytes > CUSTOMER_BYTES || announced + bytes > ALL_BYTES) return null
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
