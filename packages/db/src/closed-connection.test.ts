// @vitest-environment node
//
// What the database client does when a connection closes. The server is a loopback stand-in that speaks as much
// of the wire protocol as these cases need; there is no database.
//
// The repository patches postgres-js (patches/, `patchedDependencies` in pnpm-workspace.yaml). These cases hold
// what the patch is for, in the two builds that run under Node. The third build (Cloudflare) cannot be loaded
// here; scripts/check-dependency-patches.test.mjs checks that the patch changes it too.
import { once } from 'node:events'
import { createRequire } from 'node:module'
import net from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import postgres from 'postgres'

/** The options createDb sets, with a pool of one so that every statement uses the same connection. */
const OPTIONS = { max: 1, prepare: false, idle_timeout: 20, connect_timeout: 10 }

/**
 * 'terminate': the server says why and closes. 'cut': the connection just ends. 'reset': it ends with a TCP reset,
 * which the client sees as a socket error before the close. 'mid-answer': one row, then it ends.
 */
type Loss = 'terminate' | 'cut' | 'reset' | 'mid-answer'

const frame = (type: string, body: Buffer = Buffer.alloc(0)) => {
  const head = Buffer.alloc(5)
  head.write(type, 0)
  head.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([head, body])
}
const int16 = (n: number) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b }
const int32 = (n: number) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b }
const text = (s: string) => Buffer.from(`${s}\0`)
const fatal = (code: string, message: string) => frame('E', text(`SFATAL\0VFATAL\0C${code}\0M${message}\0`))
const authenticated = frame('R', int32(0))
const ready = (status: 'I' | 'T') => frame('Z', Buffer.from(status))

/** `select 'x'` answers one row, column v, value x. Every other statement answers no rows. */
const valueOf = (sql: string) => /^select '([\w-]+)'$/.exec(sql)?.[1]
const column = frame('T', Buffer.concat([int16(1), text('v'), int32(0), int16(0), int32(25), int16(-1), int32(-1), int16(0)]))
const row = (value: string) => frame('D', Buffer.concat([int16(1), int32(Buffer.byteLength(value)), Buffer.from(value)]))

async function standIn() {
  const state = { refuse: false, loseNext: null as Loss | null, refuseAfterLoss: false, attempts: 0, ran: [] as string[] }
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    state.attempts++
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let started = false
    let pending = Buffer.alloc(0)
    let sql = ''
    let status: 'I' | 'T' = 'I'
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk])
      if (!started) {
        if (pending.length < 4 || pending.length < pending.readInt32BE(0)) return
        pending = pending.subarray(pending.readInt32BE(0))
        started = true
        if (state.refuse) socket.end(Buffer.concat([authenticated, fatal('42501', 'permission denied for database')]))
        else socket.write(Buffer.concat([authenticated, ready('I')]))
        return
      }
      const out: Buffer[] = []
      while (pending.length >= 5 && pending.length >= pending.readInt32BE(1) + 1) {
        const type = String.fromCharCode(pending[0])
        const length = pending.readInt32BE(1)
        const body = pending.subarray(5, length + 1)
        pending = pending.subarray(length + 1)
        if (type === 'X') return void socket.end()
        if (type === 'P') {
          const from = body.indexOf(0) + 1
          sql = body.toString('utf8', from, body.indexOf(0, from))
          out.push(frame('1'))
        } else if (type === 'D') {
          out.push(frame('t', int16(0)), valueOf(sql) ? column : frame('n'))
        } else if (type === 'B') {
          out.push(frame('2'))
        } else if (type === 'E' || type === 'Q') {
          // 'E' runs the statement parsed above; 'Q' is the one-message form, which also wants the columns.
          if (type === 'Q') sql = body.toString('utf8', 0, body.indexOf(0))
          const value = valueOf(sql)
          state.ran.push(sql)
          // A row limit on 'E' is a cursor: one row, then the portal is suspended until the next 'E' or 'C'.
          const limit = type === 'E' ? body.readInt32BE(body.length - 4) : 0
          if (type === 'Q' && value) out.push(column)
          const loss = state.loseNext
          if (loss) {
            state.loseNext = null
            state.refuse = state.refuseAfterLoss
            if (loss === 'terminate') return void socket.end(fatal('57P01', 'terminating connection'))
            if (loss === 'cut') return void socket.destroy()
            if (loss === 'reset') return void socket.resetAndDestroy()
            return void socket.end(Buffer.concat([...out, row('half')]))
          }
          const command = /^(begin|commit|rollback)/i.exec(sql.trim())?.[1].toUpperCase()
          if (command) status = command === 'BEGIN' ? 'T' : 'I'
          if (value) out.push(row(value))
          out.push(value && limit ? frame('s') : frame('C', text(command ?? `SELECT ${value ? 1 : 0}`)))
          if (type === 'Q') out.push(ready(status))
        } else if (type === 'C') {
          out.push(frame('3'))
        } else if (type === 'S') {
          out.push(ready(status))
        }
      }
      if (out.length) socket.write(Buffer.concat(out))
    })
  })
  server.listen(0, 'localhost')
  await once(server, 'listening')
  const { port } = server.address() as net.AddressInfo
  return {
    state,
    port,
    url: `postgres://app@localhost:${port}/db`,
    drop: () => {
      for (const socket of sockets) socket.destroy()
    },
    close: async () => {
      for (const socket of sockets) socket.destroy()
      server.close()
      await once(server, 'close')
    },
  }
}

/** The rows of a statement, the error code it was rejected with, or 'no answer' after two seconds. */
function answer(statement: PromiseLike<Iterable<unknown>>): Promise<unknown> {
  return Promise.race([
    statement.then((rows) => Array.from(rows), (error: { code?: string }) => error.code),
    delay(2000, 'no answer', { ref: false }),
  ])
}

/** A statement that answers its own name, sent the way the applications send theirs (a tagged template). */
const ask = (sql: postgres.Sql | postgres.TransactionSql, name: string) => sql`select '${sql.unsafe(name)}'`

/** A promise that a callback resolves, so that a case can wait for what happens inside it. */
function later<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

const builds = [
  { build: 'ES module', client: postgres },
  { build: 'CommonJS', client: createRequire(import.meta.url)('postgres') as typeof postgres },
]

describe.each(builds)('a closed database connection ($build build)', ({ client }) => {
  let server: Awaited<ReturnType<typeof standIn>>
  let pools: postgres.Sql[]
  /** What nobody caught while a case ran. The client must leave nothing here. */
  let stray: string[]
  const note = (error: unknown) => stray.push(String(error))

  const open = (extra: postgres.Options<Record<string, never>> = {}) => {
    const sql = client(server.url, { ...OPTIONS, ...extra })
    pools.push(sql)
    return sql
  }

  beforeEach(async () => {
    server = await standIn()
    pools = []
    stray = []
    process.on('uncaughtException', note)
    process.on('unhandledRejection', note)
  })

  afterEach(async () => {
    process.off('uncaughtException', note)
    process.off('unhandledRejection', note)
    for (const sql of pools) await sql.end({ timeout: 0 })
    await server.close()
  })

  it.each(['terminate', 'cut'] as const)(
    'answers every request after a statement was lost (%s) and the database then refuses, and stops connecting',
    async (loss) => {
      const sql = open()
      expect(await answer(ask(sql, 'warm'))).toEqual([{ v: 'warm' }])
      server.state.loseNext = loss
      server.state.refuseAfterLoss = true
      expect(await answer(ask(sql, 'lost'))).toBe('CONNECTION_CLOSED')

      const answers: unknown[] = []
      for (let i = 0; i < 4 && !answers.includes('no answer'); i++) answers.push(await answer(ask(sql, 'x')))
      expect(answers).toEqual(['42501', '42501', '42501', '42501'])

      const before = server.state.attempts
      await delay(300)
      expect(server.state.attempts - before).toBeLessThanOrEqual(1)

      server.state.refuse = false
      expect(await answer(ask(sql, 'back'))).toEqual([{ v: 'back' }])
    },
  )

  it('answers when the connection is lost during its own type lookup and the database then refuses', async () => {
    const sql = open()
    server.state.loseNext = 'terminate'
    server.state.refuseAfterLoss = true
    expect(await answer(ask(sql, 'first'))).toBe('42501')

    const before = server.state.attempts
    await delay(300)
    expect(server.state.attempts - before).toBeLessThanOrEqual(1)
  })

  it.each(['terminate', 'cut'] as const)(
    'answers the statement when the connection is lost (%s) during the type lookup and the next one is accepted',
    async (loss) => {
      const sql = open()
      server.state.loseNext = loss
      expect(await answer(ask(sql, 'first'))).toEqual([{ v: 'first' }])
      expect(server.state.attempts).toBe(2)
    },
  )

  it('raises nothing when the type lookup ends in a socket error', async () => {
    const sql = open()
    server.state.loseNext = 'reset'
    expect(await answer(ask(sql, 'first'))).toBe('ECONNRESET')
    expect(await answer(ask(sql, 'next'))).toEqual([{ v: 'next' }])
    expect(stray).toEqual([])
  })

  /** The reservation, the error code it was rejected with, or 'no answer' after two seconds. */
  const reservation = (sql: postgres.Sql) =>
    Promise.race([
      sql.reserve().catch((error: { code?: string }) => error.code ?? 'no code'),
      delay(2000, 'no answer', { ref: false }),
    ])

  it.each(['terminate', 'cut', 'reset'] as const)(
    'gives a reservation the next connection when the type lookup for it is lost (%s)',
    async (loss) => {
      const sql = open()
      server.state.loseNext = loss
      const answered = await reservation(sql)
      expect(typeof answered, String(answered)).toBe('function')
      const reserved = answered as postgres.ReservedSql
      expect(await answer(ask(reserved, 'a'))).toEqual([{ v: 'a' }])
      reserved.release()

      expect(await answer(ask(sql, 'b'))).toEqual([{ v: 'b' }])
      expect(stray).toEqual([])
    },
  )

  it.each(['terminate', 'cut', 'reset'] as const)(
    'rejects the reservation when the type lookup for it is lost (%s) and the database then refuses',
    async (loss) => {
      const sql = open()
      server.state.loseNext = loss
      server.state.refuseAfterLoss = true
      expect(await reservation(sql)).toBe('42501')

      const before = server.state.attempts
      await delay(300)
      expect(server.state.attempts).toBe(before)

      server.state.refuse = false
      expect(await answer(ask(sql, 'back'))).toEqual([{ v: 'back' }])
      expect(stray).toEqual([])
    },
  )

  it('gives a reservation that waits for a lost connection the next one', async () => {
    const sql = open()
    const first = await sql.reserve()
    const second = reservation(sql)
    server.state.loseNext = 'terminate'
    expect(await answer(ask(first, 'lost'))).toBe('CONNECTION_CLOSED')

    const answered = await second
    expect(typeof answered, String(answered)).toBe('function')
    expect(await answer(ask(answered as postgres.ReservedSql, 'a'))).toEqual([{ v: 'a' }])
    expect(stray).toEqual([])
  })

  it('asks once for a refused reservation', async () => {
    const sql = open()
    server.state.refuse = true
    expect(await reservation(sql)).toBe('42501')
    await delay(300)
    expect(server.state.attempts).toBe(1)

    server.state.refuse = false
    expect(await answer(ask(sql, 'back'))).toEqual([{ v: 'back' }])
  })

  it('answers many statements, pipelined ones and transactions, each with its own rows', async () => {
    const sql = open()
    const names = Array.from({ length: 40 }, (_, i) => `n${i}`)
    const answers = await answer(Promise.all(names.map((name) => ask(sql, name))))
    expect((answers as Iterable<unknown>[]).map((rows) => Array.from(rows))).toEqual(names.map((v) => [{ v }]))

    const inside = sql.begin(async (tx) => [...(await ask(tx, 'a')), ...(await ask(tx, 'b'))])
    expect(await answer(inside)).toEqual([{ v: 'a' }, { v: 'b' }])
    expect(await answer(ask(sql, 'after'))).toEqual([{ v: 'after' }])
    expect(server.state.attempts).toBe(1)
  })

  it('serves the next request on a new connection after one was lost', async () => {
    const sql = open()
    for (const loss of ['terminate', 'cut'] as const) {
      expect(await answer(ask(sql, 'warm'))).toEqual([{ v: 'warm' }])
      server.state.loseNext = loss
      expect(await answer(ask(sql, 'lost'))).toBe('CONNECTION_CLOSED')
      expect(await answer(ask(sql, 'next'))).toEqual([{ v: 'next' }])
    }
  })

  it('keeps no row of a part-answered statement for the next one (no type lookup)', async () => {
    const sql = open({ fetch_types: false })
    expect(await answer(ask(sql, 'warm'))).toEqual([{ v: 'warm' }])
    server.state.loseNext = 'mid-answer'
    expect(await answer(ask(sql, 'lost'))).toBe('CONNECTION_CLOSED')

    expect(await answer(ask(sql, 'next'))).toEqual([{ v: 'next' }])
  })

  it('keeps no unsent bytes: a connection that closes before a statement went out is followed by a working one', async () => {
    let socket!: net.Socket
    const sql = open({
      // The client's own hook for the transport, so that the case can close it at a chosen moment.
      socket: async () => {
        socket = net.connect(server.port, 'localhost')
        await once(socket, 'connect')
        return socket
      },
      // Called while the statement is put together; the close then arrives before the bytes are written.
      debug: (_connection: number, query: string) => {
        if (query !== "select 'unsent'") return
        const closing = socket
        queueMicrotask(() => {
          closing.emit('close', false)
          closing.destroy()
        })
      },
    } as postgres.Options<Record<string, never>>)
    expect(await answer(ask(sql, 'warm'))).toEqual([{ v: 'warm' }])
    expect(await answer(ask(sql, 'unsent'))).toBe('CONNECTION_CLOSED')

    expect(await answer(ask(sql, 'next'))).toEqual([{ v: 'next' }])
  })

  it.each(['terminate', 'cut', 'reset'] as const)(
    'answers a transaction whose connection is lost (%s) and every later request, refused and then accepted',
    async (loss) => {
      const sql = open()
      expect(await answer(ask(sql, 'warm'))).toEqual([{ v: 'warm' }])
      server.state.refuseAfterLoss = true
      const lost = sql.begin(async (tx) => {
        server.state.loseNext = loss
        return [...(await ask(tx, 'lost'))]
      })
      expect(await answer(lost)).toBe('CONNECTION_CLOSED')

      const answers: unknown[] = []
      for (let i = 0; i < 3 && !answers.includes('no answer'); i++) answers.push(await answer(ask(sql, 'x')))
      expect(answers).toEqual(['42501', '42501', '42501'])
      expect(server.state.ran).not.toContain('rollback')

      server.state.refuse = false
      expect(await answer(ask(sql, 'back'))).toEqual([{ v: 'back' }])
      expect(stray).toEqual([])
    },
  )

  it.each(['terminate', 'cut', 'reset'] as const)(
    'serves later requests after a transaction lost its connection (%s) and the next one is accepted',
    async (loss) => {
      const sql = open()
      expect(await answer(ask(sql, 'warm'))).toEqual([{ v: 'warm' }])
      const lost = sql.begin(async (tx) => {
        server.state.loseNext = loss
        return [...(await ask(tx, 'lost'))]
      })
      expect(await answer(lost)).toBe('CONNECTION_CLOSED')

      expect(await answer(ask(sql, 'one'))).toEqual([{ v: 'one' }])
      expect(await answer(ask(sql, 'two'))).toEqual([{ v: 'two' }])
      expect(await answer(sql.begin((tx) => ask(tx, 'three')))).toEqual([{ v: 'three' }])
      expect(stray).toEqual([])
    },
  )

  it('answers a statement sent from the catch of a reset one', async () => {
    const sql = open()
    expect(await answer(ask(sql, 'warm'))).toEqual([{ v: 'warm' }])
    server.state.loseNext = 'reset'
    let fromCatch: Promise<unknown> | undefined
    await ask(sql, 'lost').catch(() => {
      fromCatch = answer(ask(sql, 'from-catch'))
    })
    expect(await fromCatch).toBe('CONNECTION_CLOSED')

    expect(await answer(ask(sql, 'next'))).toEqual([{ v: 'next' }])
    expect(stray).toEqual([])
  })

  it('answers a statement sent between the error and the close of an idle connection', async () => {
    let socket!: net.Socket
    const sql = open({
      // The client's own hook for the transport, so that the case can fail it at a chosen moment.
      socket: async () => {
        socket = net.connect(server.port, 'localhost')
        await once(socket, 'connect')
        return socket
      },
    } as postgres.Options<Record<string, never>>)
    expect(await answer(ask(sql, 'warm'))).toEqual([{ v: 'warm' }])

    // Node emits 'error' first and 'close' later; this statement is sent in between.
    let between: Promise<unknown> | undefined
    socket.once('error', () => (between = answer(ask(sql, 'between'))))
    const closed = new Promise((done) => socket.once('close', done))
    socket.destroy(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))
    await closed

    expect(await between).toBe('CONNECTION_CLOSED')
    expect(await answer(ask(sql, 'next'))).toEqual([{ v: 'next' }])
    expect(stray).toEqual([])
  })

  it.each(['terminate', 'cut', 'reset'] as const)(
    'ends a reservation with its connection (%s): later statements are refused and release() changes nothing',
    async (loss) => {
      const sql = open()
      const reserved = await sql.reserve()
      expect(await answer(ask(reserved, 'a'))).toEqual([{ v: 'a' }])
      server.state.loseNext = loss
      expect(await answer(ask(reserved, 'lost'))).toBe(loss === 'reset' ? 'ECONNRESET' : 'CONNECTION_CLOSED')
      expect(await answer(ask(reserved, 'again'))).toBe('CONNECTION_CLOSED')
      reserved.release()

      expect(await answer(ask(sql, 'p1'))).toEqual([{ v: 'p1' }])
      expect(await answer(ask(sql, 'p2'))).toEqual([{ v: 'p2' }])
      expect(await answer(ask(reserved, 'after'))).toBe('CONNECTION_CLOSED')
      expect(stray).toEqual([])
    },
  )

  it.each(['reservation', 'transaction'] as const)(
    'does not run a statement of a lost %s on the next connection',
    async (holder) => {
      const sql = open()
      const answers = later<unknown[]>()
      // The pool request waits for the connection, so the client connects again as soon as it is lost.
      const work = async (held: postgres.Sql | postgres.TransactionSql) => {
        const waiting = answer(ask(sql, 'waiting'))
        server.state.loseNext = 'terminate'
        await ask(held, 'lost').catch(() => {})
        answers.resolve([await waiting, await answer(ask(held, 'late'))])
        return []
      }
      const ended = holder === 'reservation' ? sql.reserve().then(work) : sql.begin(work)
      expect(await answer(ended)).toEqual(holder === 'reservation' ? [] : 'CONNECTION_CLOSED')

      expect(await answers.promise).toEqual([[{ v: 'waiting' }], 'CONNECTION_CLOSED'])
      expect(server.state.ran).not.toContain("select 'late'")
      expect(stray).toEqual([])
    },
  )

  it.each(['reservation', 'transaction'] as const)(
    'answers a statement still waiting behind another in a %s when the connection is lost',
    async (holder) => {
      const sql = open()
      const answers = later<unknown[]>()
      // A statement with a parameter keeps the connection to itself, so the second one waits in the client.
      const work = async (held: postgres.Sql | postgres.TransactionSql) => {
        server.state.loseNext = 'terminate'
        answers.resolve(await Promise.all([answer(held`select ${1}`), answer(ask(held, 'waiting'))]))
        return []
      }
      const ended = holder === 'reservation' ? sql.reserve().then(work) : sql.begin(work)
      expect(await answer(ended)).toEqual(holder === 'reservation' ? [] : 'CONNECTION_CLOSED')

      expect(await answers.promise).toEqual(['CONNECTION_CLOSED', 'CONNECTION_CLOSED'])
      expect(await answer(ask(sql, 'next'))).toEqual([{ v: 'next' }])
      expect(stray).toEqual([])
    },
  )

  it('serves statements that wait behind one another in a reservation, and the pool after release()', async () => {
    const sql = open()
    const reserved = await sql.reserve()
    const both = Promise.all([reserved`select ${1}`, ask(reserved, 'second')])
    expect((await answer(both) as Iterable<unknown>[]).map((rows) => Array.from(rows))).toEqual([[], [{ v: 'second' }]])
    reserved.release()
    reserved.release()

    expect(await answer(ask(sql, 'after'))).toEqual([{ v: 'after' }])
    expect(server.state.attempts).toBe(1)
    expect(stray).toEqual([])
  })

  it.each(['returns', 'throws'] as const)(
    'raises nothing when a cursor callback %s after its connection closed',
    async (end) => {
      const sql = open()
      const done = later()
      const cursor = sql`select 'c'`.cursor(1, async () => {
        server.drop()
        await delay(100)
        setImmediate(done.resolve)
        if (end === 'throws') throw new Error('callback')
      })
      expect(await answer(cursor)).toBe('CONNECTION_CLOSED')
      await done.promise
      await delay(20)

      expect(await answer(ask(sql, 'next'))).toEqual([{ v: 'next' }])
      expect(stray).toEqual([])
    },
  )

  it('reads a cursor to where its callback stops it', async () => {
    const sql = open()
    const read: unknown[] = []
    await sql`select 'c'`.cursor(1, (rows) => (read.push(...rows), read.length < 3 ? undefined : sql.CLOSE))
    expect(read).toEqual([{ v: 'c' }, { v: 'c' }, { v: 'c' }])
    expect(await answer(ask(sql, 'next'))).toEqual([{ v: 'next' }])
    expect(server.state.attempts).toBe(1)
  })
})
