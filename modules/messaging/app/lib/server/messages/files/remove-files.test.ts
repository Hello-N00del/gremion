// What the routes call to remove files: it passes the call to the chat admin client, tries what stayed again,
// never fails and writes one line about what is left.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ getSynapseAdmin: vi.fn(), removeFilesOf: vi.fn() }))
vi.mock('../synapse-admin', () => ({ getSynapseAdmin: h.getSynapseAdmin }))

import { removeFiles } from './remove-files'

const ROOM = '!room1:matrix.test'
const ANNA = '@anna:matrix.test'
const ABC = 'mxc://matrix.test/abc'
const DEF = 'mxc://matrix.test/def'
const MXCS = [ABC, null, DEF]

type OnFailure = (error: unknown, mxc: string) => void

/** The next try of the admin client: these files stay, each with this error. */
function stay(error: unknown, ...left: string[]) {
  return async (_sender: string, mxcs: string[], onFailure: OnFailure) => {
    const failed = mxcs.filter((mxc) => left.includes(mxc))
    for (const mxc of failed) onFailure(error, mxc)
    return failed.length
  }
}

/** What was asked for in each try. */
const asked = () => h.removeFilesOf.mock.calls.map(([sender, mxcs]) => [sender, mxcs])

/** The answer of removeFiles, with its pauses skipped. */
async function remove(): Promise<number> {
  const answer = removeFiles(ANNA, MXCS, ROOM)
  await vi.runAllTimersAsync()
  return answer
}

let lines: unknown[][]

beforeEach(() => {
  vi.useFakeTimers()
  h.removeFilesOf.mockReset().mockResolvedValue(0)
  h.getSynapseAdmin.mockReset().mockReturnValue({ removeFilesOf: h.removeFilesOf })
  lines = []
  vi.spyOn(console, 'error').mockImplementation((...args) => void lines.push(args))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The one log line: the room, the number, the cause and the media ids, and nothing about a person. */
function expectOneLine(cause: string, ids: string): void {
  expect(lines).toHaveLength(1)
  const line = lines[0]!.map(String).join(' ')
  expect(line).toBe(`[messages] ${ids.split(' ').length} file(s) of room ${ROOM} could not be removed (${cause}), media ids: ${ids}`)
  expect(line).not.toMatch(/anna|mxc|secret/)
}

describe('removeFiles', () => {
  it('passes the sender and the addresses on and says nothing when all went', async () => {
    expect(await remove()).toBe(0)

    expect(asked()).toEqual([[ANNA, [ABC, DEF]]])
    expect(lines).toEqual([])
  })

  it('tries once when the caller asks for no other try, and logs what stayed', async () => {
    h.removeFilesOf.mockImplementation(stay(new Error('secret'), DEF))

    const answer = removeFiles(ANNA, MXCS, ROOM, { again: false })
    await vi.runAllTimersAsync()

    expect(await answer).toBe(1)
    expect(asked()).toEqual([[ANNA, [ABC, DEF]]])
    expectOneLine('Error', 'def')
  })

  it('tries what stayed again, and says nothing when it goes then', async () => {
    h.removeFilesOf.mockImplementationOnce(stay(new Error('secret'), DEF))

    expect(await remove()).toBe(0)

    expect(asked()).toEqual([
      [ANNA, [ABC, DEF]],
      [ANNA, [DEF]],
    ])
    expect(lines).toEqual([])
  })

  it('waits a quarter of a second and then a second between three tries', async () => {
    h.removeFilesOf.mockImplementation(stay(new Error('secret'), ABC))
    const answer = removeFiles(ANNA, MXCS, ROOM)

    const calls: number[] = []
    for (const ms of [249, 1, 999, 1]) {
      await vi.advanceTimersByTimeAsync(ms)
      calls.push(h.removeFilesOf.mock.calls.length)
    }

    expect(calls).toEqual([1, 2, 2, 3])
    expect(await answer).toBe(1)
  })

  it('gives up after three tries, and writes down once what is left and why', async () => {
    h.removeFilesOf.mockImplementation(stay(Object.assign(new Error('secret'), { status: 503 }), ABC, DEF))

    expect(await remove()).toBe(2)

    expect(h.removeFilesOf).toHaveBeenCalledTimes(3)
    expectOneLine('503', 'abc def')
  })

  it('starts no further try after five seconds', async () => {
    h.removeFilesOf.mockImplementation(async (...args: Parameters<ReturnType<typeof stay>>) => {
      await new Promise((done) => setTimeout(done, 5000))
      return stay(new TypeError('secret'), DEF)(...args)
    })

    expect(await remove()).toBe(1)

    expect(h.removeFilesOf).toHaveBeenCalledTimes(1)
    expectOneLine('TypeError', 'def')
  })

  it.each([
    ['the client cannot be built', () => h.getSynapseAdmin.mockImplementation(() => { throw new Error('secret') })],
    ['the call fails', () => h.removeFilesOf.mockRejectedValue(new Error(`secret ${ABC}`))],
  ])('does not throw when %s, and counts every file as not removed', async (_name, arrange) => {
    arrange()

    expect(await remove()).toBe(2)
    expectOneLine('Error', 'abc def')
  })
})
