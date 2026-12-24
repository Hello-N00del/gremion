import { afterEach, describe, expect, it } from 'vitest'
import { takeUploadPlace } from './upload-budget'

const MB = 1_000_000
const held: (() => void)[] = []
function take(person: string, bytes: number): boolean {
  const release = takeUploadPlace(person, bytes)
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

  it('holds 120 MB of announced size in all', () => {
    const taken = ['a', 'b', 'c', 'd', 'e', 'f'].map((person) => take(person, 20 * MB))

    expect(taken).toEqual([true, true, true, true, true, true])
    expect([take('g', 1), take('g', 0)]).toEqual([false, true])
  })

  it('refuses a request that would pass the 120 MB, and takes a smaller one', () => {
    take('a', 110 * MB)

    expect([take('b', 11 * MB), take('b', 10 * MB)]).toEqual([false, true])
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
      const release = takeUploadPlace('carl', 120 * MB)!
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
