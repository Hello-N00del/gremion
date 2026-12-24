// The one merge rule for everything that puts entries into a room: the stream, the history and a
// confirmed deletion.
import { describe, expect, it } from 'vitest'
import type { MatrixMessage } from '$lib/stores/matrix'
import { mergeMessages } from './merge-messages'

function msg(eventId: string, ts: number, extra: Partial<MatrixMessage> = {}): MatrixMessage {
  return {
    eventId,
    sender: '@eins:matrix.test',
    senderDisplayName: 'Testperson Eins',
    type: 'm.text',
    body: `Text ${eventId}`,
    ts,
    ...extra,
  }
}

const deletedCopy = (of: MatrixMessage): MatrixMessage => ({
  eventId: of.eventId,
  sender: of.sender,
  senderDisplayName: of.senderDisplayName,
  type: of.type,
  body: '',
  ts: of.ts,
  deleted: true,
})

const ids = (list: MatrixMessage[]) => list.map((m) => m.eventId)

const POLL = {
  question: 'Welcher Tag passt?',
  answers: [
    { id: '1', text: 'Montag' },
    { id: '2', text: 'Dienstag' },
  ],
  maxSelections: 1,
  disclosed: true,
}

describe('mergeMessages — union and order', () => {
  it('puts older and newer entries in time order, the newest last', () => {
    const loaded = [msg('$c', 300), msg('$d', 400)]

    expect(ids(mergeMessages(loaded, [msg('$a', 100), msg('$e', 500), msg('$b', 200)]))).toEqual([
      '$a',
      '$b',
      '$c',
      '$d',
      '$e',
    ])
  })

  it('keeps each event once', () => {
    const loaded = [msg('$a', 100), msg('$b', 200)]

    const merged = mergeMessages(loaded, [msg('$b', 200), msg('$a', 100), msg('$c', 300), msg('$c', 300)])

    expect(ids(merged)).toEqual(['$a', '$b', '$c'])
  })

  it('keeps the present order of entries with the same time', () => {
    const loaded = [msg('$y', 100), msg('$x', 100)]

    expect(ids(mergeMessages(loaded, [msg('$x', 100), msg('$z', 100)]))).toEqual(['$y', '$x', '$z'])
  })

  it('keeps an entry without a time behind the entry it follows', () => {
    const loaded = [msg('$a', 100), msg('$none', 0)]

    expect(ids(mergeMessages(loaded, [msg('$b', 200), msg('$early', 50)]))).toEqual(['$early', '$a', '$none', '$b'])
  })

  it('leaves a known entry as it is', () => {
    const loaded = [msg('$a', 100, { own: true })]

    const merged = mergeMessages(loaded, [msg('$a', 100, { body: 'Zweite Zustellung' })])

    expect(merged).toEqual(loaded)
  })

  it('does not change the list it was given', () => {
    const loaded = [msg('$b', 200)]

    mergeMessages(loaded, [msg('$a', 100)], ['$b'])

    expect(loaded).toEqual([msg('$b', 200)])
  })
})

describe('mergeMessages — deleted wins', () => {
  it('replaces the whole entry with a deleted copy', () => {
    const live = { ...msg('$a', 100, { url: '/media/a', own: true }), attachedLater: ['datei'] }

    const merged = mergeMessages([live], [deletedCopy(live)])

    expect(merged).toStrictEqual([deletedCopy(live)])
  })

  it('never lets a live copy replace a deleted one', () => {
    const gone = deletedCopy(msg('$a', 100))

    expect(mergeMessages([gone], [msg('$a', 100)])).toStrictEqual([gone])
    expect(mergeMessages([], [gone, msg('$a', 100)])).toStrictEqual([gone])
  })

  it('leaves only sender and time of a redacted entry, whatever it held', () => {
    const live = { ...msg('$a', 100, { url: '/media/a', own: true, poll: POLL }), attachedLater: ['datei'] }

    const merged = mergeMessages([live], [], ['$a'])

    expect(merged).toStrictEqual([{ ...deletedCopy(live), own: true }])
  })

  it('applies a redaction to an entry that arrives in the same call', () => {
    const merged = mergeMessages([], [msg('$a', 100)], ['$a', '$unknown'])

    expect(merged).toStrictEqual([deletedCopy(msg('$a', 100))])
  })
})

describe('mergeMessages — polls', () => {
  const poll = msg('$p', 100, { type: 'org.matrix.msc3381.poll.start', body: POLL.question, poll: POLL })

  it('keeps the poll field of a poll', () => {
    expect(mergeMessages([], [poll])[0]!.poll).toEqual(POLL)
    expect(mergeMessages([poll], [poll, msg('$a', 50)])[1]!.poll).toEqual(POLL)
  })

  it('drops text and poll of a deleted poll', () => {
    const merged = mergeMessages([poll], [deletedCopy(poll)])

    expect(merged[0]!.body).toBe('')
    expect(merged[0]!.poll).toBeUndefined()
  })
})
