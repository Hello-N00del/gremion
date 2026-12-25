import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { takeUploadPlace } from './upload-budget'

const MB = 1_000_000
const LARGEST = 20 * 1024 * 1024
const held: (() => void)[] = []
function take(person: string, bytes: number, customer = 'stura'): boolean {
  const release = takeUploadPlace(customer, person, bytes)
  if (release) held.push(release)
  return release !== null
}
afterEach(() => {
  for (const release of held.splice(0)) release()
})

let clock = Date.UTC(2030, 0, 1)
beforeEach(() => {
  clock += 3_600_000
  vi.useFakeTimers({ toFake: ['Date'], now: clock })
})

describe('the upload budget of the process', () => {
  it('gives one person three places at once, and every other person their own', () => {
    expect([take('anna', 1), take('anna', 1), take('anna', 1), take('anna', 1), take('ben', 1)]).toEqual([true, true, true, false, true])
  })

  it('counts a person of one customer apart from the same name of another', () => {
    take('anna', 1)
    take('anna', 1)
    take('anna', 1)

    expect([take('anna', 1), take('anna', 1, 'test')]).toEqual([false, true])
  })

  it('gives a customer that uploads alone all 120 MB: five of the largest', () => {
    const taken = ['a', 'b', 'c', 'd', 'e', 'f'].map((person) => take(person, LARGEST))

    expect(taken).toEqual([true, true, true, true, true, false])
  })

  it('leaves a colleague 16 MB beside a person who holds three of the largest', () => {
    take('anna', LARGEST)
    take('anna', LARGEST)
    take('anna', LARGEST)

    expect(take('ben', 16 * MB)).toBe(true)
  })

  it('holds one customer to 78 MB while another uploads too', () => {
    take('a', 1, 'test')
    take('a', 40 * MB)
    take('b', 38 * MB)

    expect([take('c', 1), take('c', 0), take('c', 41 * MB, 'test')]).toEqual([false, true, true])
  })

  it('keeps what comes free for another customer that was refused, up to its share', () => {
    ;['a', 'b', 'c', 'd', 'e'].map((person) => take(person, LARGEST))
    const refused = take('a', LARGEST, 'test')
    held[0]!()

    expect([refused, take('f', LARGEST), take('a', LARGEST, 'test')]).toEqual([false, false, true])
  })

  it('counts another customer for 10 minutes after it last asked', () => {
    take('a', 1, 'test')
    take('a', 78 * MB)
    vi.setSystemTime(clock + 10 * 60_000 - 1)
    const within = take('b', 1)
    vi.setSystemTime(clock + 10 * 60_000)

    expect([within, take('b', 1)]).toEqual([false, true])
  })

  it('holds 120 MB of announced size in all', () => {
    take('a', 78 * MB)
    take('b', 42 * MB, 'test')

    expect([take('c', 1, 'third'), take('c', 0, 'third')]).toEqual([false, true])
  })

  it('refuses a request that would pass the 120 MB, and takes a smaller one', () => {
    take('a', 78 * MB)
    take('b', 32 * MB, 'test')

    expect([take('c', 11 * MB, 'third'), take('c', 10 * MB, 'third')]).toEqual([false, true])
  })

  it('takes a place back once, however often it is given', () => {
    take('anna', 100 * MB)
    take('anna', 10 * MB)
    const [first] = held
    first!()
    first!()

    expect([take('anna', 110 * MB), take('anna', 1), take('anna', 1), take('anna', 0)]).toEqual([true, false, false, true])
  })

  it('has the place again after the work failed', async () => {
    const work = async () => {
      const release = takeUploadPlace('stura', 'carl', 120 * MB)!
      try {
        throw new Error('upload failed')
      } finally {
        release()
      }
    }

    await expect(work()).rejects.toThrow('upload failed')
    expect(take('carl', 120 * MB)).toBe(true)
  })
})
