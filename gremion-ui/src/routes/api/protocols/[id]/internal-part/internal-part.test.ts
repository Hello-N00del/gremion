import { describe, it, expect, vi, beforeEach } from 'vitest'

// PUT /api/protocols/[id]/internal-part: the one place the internal part of the minutes is written.
const h = vi.hoisted(() => ({ write: vi.fn() }))
vi.mock('$lib/server/protocols/protocol-internal-db', () => ({ writeInternalPart: h.write }))

import { PUT } from './+server'

const ID = '123e4567-e89b-12d3-a456-426614174001'
const MARKER = 'QUITTENBROT'
const ev = (body: unknown, roles: string[] = ['council-admin']) =>
  ({
    locals: { user: { id: 'u1', roles } },
    params: { id: ID },
    request: { json: async () => body },
  }) as never
const statusOf = (event: never) =>
  PUT(event).then((r) => r.status, (e: { status?: number }) => e.status ?? 500)

beforeEach(() => {
  h.write.mockReset().mockImplementation(async (_id: string, text: string) => ({ refused: null, internalPart: text.trim() ? text : null }))
})

describe('saving the internal part', () => {
  it('stores the text for an administrator and answers it back', async () => {
    const response = await PUT(ev({ text: MARKER }))
    expect(await response.json()).toEqual({ internalPart: MARKER })
    expect(h.write).toHaveBeenCalledWith(ID, MARKER)
  })

  it('answers null for an empty save', async () => {
    expect(await (await PUT(ev({ text: ' ' }))).json()).toEqual({ internalPart: null })
  })

  it.each(['member', 'guest', 'body_admin', 'finance'])('is refused to the role %s, and nothing is written', async (role) => {
    expect(await statusOf(ev({ text: MARKER }, [role]))).toBe(403)
    expect(h.write).not.toHaveBeenCalled()
  })

  it.each([
    ['no body', null],
    ['no text', {}],
    ['a number', { text: 7 }],
    ['a list', { text: ['a'] }],
    ['the character U+0000', { text: 'a\u0000b' }],
    ['50,001 characters', { text: 'a'.repeat(50_001) }],
  ])('refuses %s with 400 and writes nothing', async (_name, body) => {
    expect(await statusOf(ev(body))).toBe(400)
    expect(h.write).not.toHaveBeenCalled()
  })

  it('names the limit when it refuses a longer text', async () => {
    await expect(PUT(ev({ text: 'a'.repeat(50_001) }))).rejects.toMatchObject({
      status: 400, body: { message: 'Der interne Teil ist zu lang (höchstens 50.000 Zeichen).' },
    })
  })

  it('takes 50,000 characters', async () => {
    expect(await statusOf(ev({ text: 'a'.repeat(50_000) }))).toBe(200)
  })

  it('answers 404 for minutes that do not exist and 403 once they are no draft', async () => {
    h.write.mockResolvedValue({ refused: 'missing' })
    expect(await statusOf(ev({ text: MARKER }))).toBe(404)
    h.write.mockResolvedValue({ refused: 'notDraft' })
    await expect(PUT(ev({ text: MARKER }))).rejects.toMatchObject({
      status: 403,
      body: { message: 'Der interne Teil lässt sich nur im Entwurf bearbeiten.' },
    })
  })

  it('a failed write reports its code and none of the text', async () => {
    h.write.mockRejectedValue(
      Object.assign(new Error(`insert failed for ${MARKER}`), { code: '53100', detail: MARKER, parameters: [MARKER] }),
    )
    const thrown = await PUT(ev({ text: MARKER })).then(() => null, (e: unknown) => e)
    expect(thrown).toBeInstanceOf(Error)
    // entries, not the message and stack: what the driver hangs on its error, as detail and parameters
    const rest = Object.fromEntries(Object.entries(thrown as Error))
    expect((thrown as Error).message).toContain('53100')
    expect(`${(thrown as Error).message} ${(thrown as Error).stack} ${JSON.stringify(rest)}`).not.toContain(MARKER)
    expect((thrown as Error).cause).toBeUndefined()
  })

  it('reports a code that is not text as unknown', async () => {
    h.write.mockRejectedValue(Object.assign(new Error('insert failed'), { code: { note: MARKER } }))
    await expect(PUT(ev({ text: MARKER }))).rejects.toThrow('[protocols/internal-part] not saved: unknown')
  })
})
