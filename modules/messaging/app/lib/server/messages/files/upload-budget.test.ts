import { afterEach, describe, expect, it } from 'vitest'
import { takeUploadPlace } from './upload-budget'

const MB = 1_000_000
const held: (() => void)[] = []
function take(person: string, bytes: number, customer = 'stura'): boolean {
  const release = takeUploadPlace(customer, person, bytes)
  if (release) held.push(release)
  return release !== null
}
afterEach(() => {
  for (const release of held.splice(0)) release()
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

  it('holds 80 MB of announced size for one customer, and leaves the rest to the others', () => {
    const taken = ['a', 'b', 'c', 'd'].map((person) => take(person, 20 * MB))

    expect(taken).toEqual([true, true, true, true])
    expect([take('e', 1), take('e', 0), take('e', 40 * MB, 'test')]).toEqual([false, true, true])
  })

  it('takes three uploads of the largest size from one person', () => {
    const largest = 20 * 1024 * 1024

    expect([take('anna', largest), take('anna', largest), take('anna', largest)]).toEqual([true, true, true])
  })

  it('holds 120 MB of announced size in all', () => {
    take('a', 80 * MB)
    take('b', 40 * MB, 'test')

    expect([take('c', 1, 'third'), take('c', 0, 'third')]).toEqual([false, true])
  })

  it('refuses a request that would pass the 120 MB, and takes a smaller one', () => {
    take('a', 80 * MB)
    take('b', 30 * MB, 'test')

    expect([take('c', 11 * MB, 'third'), take('c', 10 * MB, 'third')]).toEqual([false, true])
  })

  it('takes a place back once, however often it is given', () => {
    take('anna', 70 * MB)
    take('anna', 10 * MB)
    const [first] = held
    first!()
    first!()

    expect([take('anna', 70 * MB), take('anna', 1), take('anna', 1), take('anna', 0)]).toEqual([true, false, false, true])
  })

  it('has the place again after the work failed', async () => {
    const work = async () => {
      const release = takeUploadPlace('stura', 'carl', 80 * MB)!
      try {
        throw new Error('upload failed')
      } finally {
        release()
      }
    }

    await expect(work()).rejects.toThrow('upload failed')
    expect(take('carl', 80 * MB)).toBe(true)
  })
})
