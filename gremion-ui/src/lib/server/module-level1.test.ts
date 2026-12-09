import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Level 1 of module enablement: the platform record read per request (module-level1.ts). The default reader is
// exercised with a stubbed postgres client, so no connection is opened: the pool size, the timeout, the single
// query and the log line are what is pinned.

const privateEnv: Record<string, string | undefined> = {}
vi.mock('$env/dynamic/private', () => ({ env: privateEnv }))

const queries: { text: string; values: unknown[] }[] = []
let queryImpl: () => Promise<{ module_key: string }[]> = async () => []
const postgresMock = vi.fn((_url: string, _opts?: unknown) => {
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ text: strings.join('?'), values })
    return queryImpl()
  }
  return sql
})
vi.mock('postgres', () => ({ default: (url: string, opts?: unknown) => postgresMock(url, opts) }))

const URL_WITH_PASSWORD = 'postgresql://reader:example-pw@db.example.org:5432/platform'

async function load() {
  return await import('./module-level1')
}

describe('level1Enforced', () => {
  beforeEach(() => {
    delete privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL
  })
  it('is off without the platform enablement URL, and for an empty one (compose passes "" when unset)', async () => {
    const { level1Enforced } = await load()
    expect(level1Enforced()).toBe(false)
    privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = ''
    expect(level1Enforced()).toBe(false)
  })
  it('is on with the URL', async () => {
    privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = URL_WITH_PASSWORD
    const { level1Enforced } = await load()
    expect(level1Enforced()).toBe(true)
  })
})

describe('getLevel1', () => {
  it('answers the enabled module keys', async () => {
    const { getLevel1 } = await load()
    const res = await getLevel1('c-1', async () => new Set(['board', 'calendar']))
    expect(res).toEqual({ ok: true, enabled: new Set(['board', 'calendar']) })
  })
  it('answers unavailable (never throws) when the reader rejects', async () => {
    const { getLevel1 } = await load()
    const res = await getLevel1('c-1', async () => {
      throw new Error('boom')
    })
    expect(res).toEqual({ ok: false, reason: 'unavailable' })
  })
})

describe('getLevel1ForRequest: one read per request', () => {
  it('shares one read between callers of the same request and customer', async () => {
    const { getLevel1ForRequest, _setLevel1ReaderForTests } = await load()
    const spy = vi.fn(async () => new Set(['board']) as ReadonlySet<string>)
    _setLevel1ReaderForTests(spy)
    const request = {}
    const [a, b, c] = await Promise.all([
      getLevel1ForRequest(request, 'c-1'),
      getLevel1ForRequest(request, 'c-1'),
      getLevel1ForRequest(request, 'c-1'),
    ])
    expect(spy).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
    expect(b).toBe(c)
    _setLevel1ReaderForTests(null)
  })
  it('reads again for another request', async () => {
    const { getLevel1ForRequest, _setLevel1ReaderForTests } = await load()
    const spy = vi.fn(async () => new Set<string>())
    _setLevel1ReaderForTests(spy)
    await getLevel1ForRequest({}, 'c-1')
    await getLevel1ForRequest({}, 'c-1')
    expect(spy).toHaveBeenCalledTimes(2)
    _setLevel1ReaderForTests(null)
  })
})

describe('default reader', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    queries.length = 0
    queryImpl = async () => [{ module_key: 'board' }, { module_key: 'files' }]
    privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = URL_WITH_PASSWORD
    const { _setLevel1ReaderForTests } = await load()
    _setLevel1ReaderForTests(null)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('opens one pool of at most 3 with a 2 s limit and runs the single enablement query', async () => {
    const { getLevel1 } = await load()
    const res = await getLevel1('11111111-1111-7111-8111-111111111111')
    expect(res).toEqual({ ok: true, enabled: new Set(['board', 'files']) })
    expect(postgresMock).toHaveBeenCalledTimes(1)
    expect(postgresMock.mock.calls[0]![1]).toMatchObject({ max: 3, connect_timeout: 2, connection: { statement_timeout: 2000 } })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.text).toMatch(/plt\.module_enablement/)
    expect(queries[0]!.text).toMatch(/JOIN plt\.module /)
    expect(queries[0]!.text).toMatch(/state = 'enabled'/)
    expect(queries[0]!.values).toEqual(['11111111-1111-7111-8111-111111111111'])
  })

  it('reuses the pool', async () => {
    const { getLevel1 } = await load()
    await getLevel1('c-1')
    await getLevel1('c-2')
    expect(postgresMock).toHaveBeenCalledTimes(1)
  })

  it('answers unavailable when the query hangs past 2 s', async () => {
    vi.useFakeTimers()
    queryImpl = () => new Promise(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { getLevel1 } = await load()
    const pending = getLevel1('c-1')
    await vi.advanceTimersByTimeAsync(2100)
    expect(await pending).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('logs one line with an error code and never the URL, the password or the message', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    queryImpl = async () => {
      throw Object.assign(new Error(`connect failed for ${URL_WITH_PASSWORD}`), { code: 'ECONNREFUSED' })
    }
    const { getLevel1 } = await load()
    expect(await getLevel1('c-1')).toEqual({ ok: false, reason: 'unavailable' })
    expect(err).toHaveBeenCalledTimes(1)
    const line = String(err.mock.calls[0]![0])
    expect(line).toContain('ECONNREFUSED')
    expect(line).not.toContain('example-pw')
    expect(line).not.toContain('db.example.org')
    expect(line).not.toContain('postgresql://')
    expect(err.mock.calls[0]).toHaveLength(1)
  })

  it('rate-limits the log: a burst of failures writes one line, and a failing platform is not asked again at once', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    let calls = 0
    queryImpl = async () => {
      calls++
      throw Object.assign(new Error('x'), { code: '57P01' })
    }
    const { getLevel1 } = await load()
    for (let i = 0; i < 5; i++) expect(await getLevel1(`c-${i}`)).toEqual({ ok: false, reason: 'unavailable' })
    expect(err).toHaveBeenCalledTimes(1)
    expect(calls).toBe(1)
  })

  // One customer whose read fails for its own reason (a value the query cannot use) must not give every other
  // customer a 503: only a failure of the platform itself (connection, timeout, server shutdown) starts the backoff.
  it('a query error of one customer does not make the next customer unavailable (two customers)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    queryImpl = async () => []
    const { getLevel1 } = await load()
    const good = '11111111-1111-7111-8111-111111111111'
    queryImpl = async () => [{ module_key: 'board' }]
    expect(await getLevel1(good)).toEqual({ ok: true, enabled: new Set(['board']) })
    queryImpl = async () => {
      throw Object.assign(new Error('invalid input syntax'), { name: 'PostgresError', code: '22P02' })
    }
    expect(await getLevel1('not-a-uuid')).toEqual({ ok: false, reason: 'unavailable' })
    queryImpl = async () => [{ module_key: 'board' }]
    expect(await getLevel1(good)).toEqual({ ok: true, enabled: new Set(['board']) })
  })

  it('a connection failure still backs off for every customer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { getLevel1 } = await load()
    queryImpl = async () => {
      throw Object.assign(new Error('x'), { code: 'CONNECTION_CLOSED' })
    }
    expect(await getLevel1('c-1')).toEqual({ ok: false, reason: 'unavailable' })
    queryImpl = async () => [{ module_key: 'board' }]
    expect(await getLevel1('c-2')).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('a server shutdown class error (57P01, a PostgresError) backs off too', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { getLevel1 } = await load()
    queryImpl = async () => {
      throw Object.assign(new Error('x'), { name: 'PostgresError', code: '57P01' })
    }
    await getLevel1('c-1')
    queryImpl = async () => [{ module_key: 'board' }]
    expect(await getLevel1('c-2')).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('falls back to a safe code for an error without a plain code', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    queryImpl = async () => {
      throw Object.assign(new Error('x'), { code: 'has spaces and postgresql://u:p@h/db' })
    }
    const { getLevel1 } = await load()
    await getLevel1('c-1')
    expect(String(err.mock.calls[0]![0])).not.toContain('postgresql://')
    expect(String(err.mock.calls[0]![0])).toContain('UNKNOWN')
  })
})
