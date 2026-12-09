// modules/handover/test/people-matcher.test.ts
//
// The rule that decides whether a text names an erased person, without a database. A redaction cannot be
// taken back, so the cases that must NOT match are as much the point as the ones that must.
import { describe, expect, it } from 'vitest'
import { ERASED_NAME, matcherOf, namesPerson, namesPersonAt, pathHoldsNames, retryOnDeadlock, scrubText } from '../src/store/people.ts'

const ID = '0192f4a0-7a3e-7c11-9d2e-5a6b7c8d9e0f'
const mine = (...names: string[]) => matcherOf(ID, names, 'erased-0123456789abcdef')
const mineAmong = (others: string[], ...names: string[]) => matcherOf(ID, names, 'erased-0123456789abcdef', others)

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

// A sealed value is redacted by NAME only where the document can hold text about a person. A redaction cannot be
// undone, so a code, an enum or a key that happens to read like somebody's name must stay readable.
describe('where a sealed snapshot may name a person', () => {
  it.each([
    '/track/name',
    '/sections/0/title',
    '/sections/12/body',
    '/gaps/3/note',
    '/questions/0/question',
    '/questions/1/answer',
    '/signatories/0/capacity',
    '/signatories/2/displayName',
    '/contributions/0/payload/items/4/title',
    '/contributions/1/payload/items/0/detail',
  ])('%s can hold a name', (path) => {
    expect(pathHoldsNames(path)).toBe(true)
  })

  it.each([
    '/track/key',
    '/track/id',
    '/v',
    '/frozenAt',
    '/event/id',
    '/event/termEnd',
    '/event/createdAt',
    '/sections/0/sectionType',
    '/sections/0/sourceKind',
    '/sections/0/moduleId',
    '/sections/0/id',
    '/gaps/0/code',
    '/gaps/0/stepKey',
    '/gaps/0/createdAt',
    '/steps/0/stepId',
    '/steps/0/moduleId',
    '/signatories/0/partyKind',
    '/signatories/0/stepUpAt',
    '/signatories/0/signedAt',
    '/questions/0/createdAt',
    '/contributions/0/status',
    '/contributions/0/moduleId',
    '/contributions/0/sectionType',
    '/contributions/0/fetchedAt',
    '/retention/anchor',
    '/retention/retainUntil',
  ])('%s cannot, whatever it reads', (path) => {
    expect(pathHoldsNames(path)).toBe(false)
  })

  it('a code or key that equals the whole name is left alone, the same text in a note is not', () => {
    const m = mine('Open Threads')
    expect(namesPersonAt('/sections/0/sectionType', 'Open Threads', m)).toBe(false)
    expect(namesPersonAt('/gaps/0/stepKey', 'open threads', m)).toBe(false)
    expect(namesPersonAt('/gaps/0/note', 'Open Threads', m)).toBe(true)
    expect(namesPersonAt('/gaps/0/note', 'bitte Open Threads fragen', m)).toBe(true)
  })

  it('the id is matched on every path, as before', () => {
    const m = mine('Erika Mustermann')
    for (const path of ['/event/outgoingUserId', '/signatories/0/userId', '/gaps/0/createdBy', '/steps/0/completedBy', '/contributions/0/payload/items/0/assignee', '/sections/0/sectionType']) {
      expect(namesPersonAt(path, ID, m)).toBe(true)
    }
    expect(namesPersonAt('/sections/0/id', 'not the id', m)).toBe(false)
  })
})

// The bare-s genitive ('Jan Peters') is ambiguous: it can be the genitive of the known name 'Jan Peter' or a
// different person called Jan Peters. Taking the wrong one cannot be undone.
describe('a bare s behind a name does not take a different person', () => {
  const jan = mine('Jan Peter')

  it('a text that as a whole is the name plus s stays', () => {
    expect(namesPerson('Jan Peters', jan)).toBe(false)
    expect(scrubText('Jan Peters', jan)).toBe('Jan Peters')
    expect(namesPersonAt('/gaps/0/note', 'jan   peters', jan)).toBe(false)
  })

  it('inside a longer text the genitive is still taken, with and without an apostrophe', () => {
    expect(scrubText('Jan Peters Ordner', jan)).toBe('[erased] Ordner')
    expect(scrubText("Jan Peter's Ordner", jan)).toBe('[erased] Ordner')
    expect(scrubText('Ordner von Jan Peter', jan)).toBe('Ordner von [erased]')
    expect(namesPerson("Jan Peter's", jan)).toBe(true)
    expect(namesPerson('Jan Peter', jan)).toBe(true)
  })

  it('when Jan Peters is the known name of another signatory, he stays everywhere', () => {
    const m = mineAmong(['Jan Peters'], 'Jan Peter')
    expect(namesPerson('Jan Peters Ordner', m)).toBe(false)
    expect(scrubText('Ordner von Jan Peters und Jan Peter', m)).toBe('Ordner von Jan Peters und [erased]')
    expect(scrubText("Jan Peter's Ordner", m)).toBe('[erased] Ordner')
    expect(scrubText('Jan Peter ruft an', m)).toBe('[erased] ruft an')
    expect(namesPerson('JAN   PETERS', m)).toBe(false)
  })

  it('the name of another signatory that is unrelated changes nothing', () => {
    const m = mineAmong(['Lisa Meier'], 'Jan Peter')
    expect(scrubText('Jan Peters Ordner', m)).toBe('[erased] Ordner')
  })
})
