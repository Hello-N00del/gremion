// What the routes call to remove files: it passes the call to the chat admin client, never fails and writes one
// line about what stayed behind.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ getSynapseAdmin: vi.fn(), removeFilesOf: vi.fn() }))
vi.mock('../synapse-admin', () => ({ getSynapseAdmin: h.getSynapseAdmin }))

import { removeFiles } from './remove-files'

const ROOM = '!room1:matrix.test'
const ANNA = '@anna:matrix.test'
const MXCS = ['mxc://matrix.test/abc', null, 'mxc://matrix.test/def']

let lines: unknown[][]

beforeEach(() => {
  h.removeFilesOf.mockReset().mockResolvedValue(0)
  h.getSynapseAdmin.mockReset().mockReturnValue({ removeFilesOf: h.removeFilesOf })
  lines = []
  vi.spyOn(console, 'error').mockImplementation((...args) => void lines.push(args))
})
afterEach(() => vi.restoreAllMocks())

/** The one log line: the room and the number, and nothing about a person or a file. */
function expectOneLine(count: number): void {
  expect(lines).toHaveLength(1)
  const line = lines[0]!.map(String).join(' ')
  expect(line).toContain(ROOM)
  expect(line).toContain(String(count))
  expect(line).not.toMatch(/anna|mxc|abc|def|secret/)
}

describe('removeFiles', () => {
  it('passes sender and addresses on and says nothing when all went', async () => {
    expect(await removeFiles(ANNA, MXCS, ROOM)).toBe(0)

    expect(h.removeFilesOf).toHaveBeenCalledWith(ANNA, MXCS)
    expect(lines).toEqual([])
  })

  it('answers the number that stayed and writes it down once', async () => {
    h.removeFilesOf.mockResolvedValue(2)

    expect(await removeFiles(ANNA, MXCS, ROOM)).toBe(2)
    expectOneLine(2)
  })

  it.each([
    ['the client cannot be built', () => h.getSynapseAdmin.mockImplementation(() => { throw new Error('secret') })],
    ['the call fails', () => h.removeFilesOf.mockRejectedValue(new Error('secret mxc://matrix.test/abc'))],
  ])('does not throw when %s, and counts every file as not removed', async (_name, arrange) => {
    arrange()

    expect(await removeFiles(ANNA, MXCS, ROOM)).toBe(3)
    expectOneLine(3)
  })
})
