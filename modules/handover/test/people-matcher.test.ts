// modules/handover/test/people-matcher.test.ts
//
// The rule that decides whether a text names an erased person, without a database. A redaction cannot be
// taken back, so the cases that must NOT match are as much the point as the ones that must.
import { describe, expect, it } from 'vitest'
import { ERASED_NAME, matcherOf, namesPerson, retryOnDeadlock, scrubText } from '../src/store/people.ts'

const ID = '0192f4a0-7a3e-7c11-9d2e-5a6b7c8d9e0f'
const mine = (...names: string[]) => matcherOf(ID, names, 'erased-0123456789abcdef')

describe('a multi-word name', () => {
  const m = mine('Erika Mustermann')

  it.each([
    ['Erika Mustermann ist erreichbar', '[erased] ist erreichbar'],
    ['Erika Mustermanns Ordner', '[erased] Ordner'],
    ['Erika Mustermann’s Ordner', '[erased] Ordner'],
    ["Erika Mustermann's Ordner", '[erased] Ordner'],
    ['Frau erika MUSTERMANN, Raum 4', 'Frau [erased], Raum 4'],
    ['Erika   Mustermann', ERASED_NAME],
    ['Erika\nMustermann ruft an', '[erased] ruft an'],
    ['Erika Mustermann ruft an', '[erased] ruft an'],
    ['(Erika Mustermann)', '([erased])'],
  ])('%j names her', (text, scrubbed) => {
    expect(namesPerson(text, m)).toBe(true)
    expect(scrubText(text, m)).toBe(scrubbed)
  })

  it.each(['Erika Mustermannsen kommt', 'Erika Mustermannn', 'Erika Mustermann1', 'ErikaMustermann', 'Erika', 'Mustermann', 'Erika Muster', 'XErika Mustermann'])(
    '%j does not',
    (text) => {
      expect(namesPerson(text, m)).toBe(false)
      expect(scrubText(text, m)).toBe(text)
    },
  )

  it.each([
    ['Erika Mustermann-Schulz', 'a longer double name'],
    ['Erika Mustermann‐Schulz', 'a longer double name with the typographic hyphen'],
    ['Erika Mustermanns-Schulz', 'a genitive inside a double name'],
    ['Anna-Erika Mustermann', 'a double first name'],
    ['Anna‑Erika Mustermann', 'a double first name with the non-breaking hyphen'],
  ])('%j (%s) is somebody else and is left alone', (text) => {
    expect(namesPerson(text, m)).toBe(false)
    expect(scrubText(text, m)).toBe(text)
  })

  it.each([
    ['Erika Mustermann - Kassenwart', '[erased] - Kassenwart'],
    ['Kassenwart: Erika Mustermann- und Frau Klein', 'Kassenwart: [erased]- und Frau Klein'],
    ['Erika Mustermann-', '[erased]-'],
    ['Erika Mustermann, Erika Mustermann-Schulz', '[erased], Erika Mustermann-Schulz'],
  ])('a hyphen that joins nothing does not hide her: %j', (text, scrubbed) => {
    expect(namesPerson(text, m)).toBe(true)
    expect(scrubText(text, m)).toBe(scrubbed)
  })

  it('knows a name in any Unicode form', () => {
    const jm = mine('Jörg Müller')
    const decomposed = 'Jörg Müller ist da'
    expect(namesPerson(decomposed, jm)).toBe(true)
    expect(scrubText(decomposed, jm)).toBe('[erased] ist da')
    expect(namesPerson('Jörg Müller', mine('Jörg  Müller'))).toBe(true)
  })
})

describe('a single-word name', () => {
  const m = mine('Jan')
  it('is the whole value only', () => {
    expect(namesPerson('Jan', m)).toBe(true)
    expect(namesPerson('  jan ', m)).toBe(true)
    for (const text of ['Januar', 'Jan Hoffmann', 'Jans Ordner', 'neben Jan']) expect(namesPerson(text, m)).toBe(false)
  })
})

describe('a deadlock victim runs again', () => {
  const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' })

  it('retries a 40P01 and returns the result of the run that finished', async () => {
    let calls = 0
    const out = await retryOnDeadlock(async () => {
      calls += 1
      if (calls < 3) throw deadlock
      return 'done'
    })
    expect({ out, calls }).toEqual({ out: 'done', calls: 3 })
  })

  it('does not retry another failure, and gives up on a deadlock that keeps coming', async () => {
    let calls = 0
    await expect(
      retryOnDeadlock(async () => {
        calls += 1
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(calls).toBe(1)
    calls = 0
    await expect(
      retryOnDeadlock(async () => {
        calls += 1
        throw deadlock
      }),
    ).rejects.toBe(deadlock)
    expect(calls).toBe(5)
  })
})

describe('the id', () => {
  it('is replaced by the pseudonym, inside a text only when it is long enough to be one', () => {
    const m = mine('Erika Mustermann')
    expect(scrubText(ID, m)).toBe('erased-0123456789abcdef')
    expect(scrubText(`zugewiesen an ${ID}`, m)).toBe('zugewiesen an erased-0123456789abcdef')
    const short = matcherOf('abc', [], 'erased-0123456789abcdef')
    expect(namesPerson('abcdef', short)).toBe(false)
  })
})
