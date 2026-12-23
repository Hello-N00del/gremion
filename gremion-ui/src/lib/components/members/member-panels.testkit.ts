// The stubbed server of the member panel tests: records every request and answers what the test set.
import { vi } from 'vitest'

type Call = { url: string; method: string; body: any }

export function stubServer() {
  const server = { calls: [] as Call[], answer: { status: 200, body: { success: true, data: {} } as unknown } }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      server.calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null })
      return new Response(JSON.stringify(server.answer.body), { status: server.answer.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
  return server
}

export const STEP_UP = { status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } }
