// modules/handover/app/lib/handover/track-client.ts
//
// The browser's calls to the track routes (/api/handover/tracks/**), one function each. Nothing here decides
// who may do what: the routes do, and answer with { error: <code> } which the screens turn into a text with
// errorLabel. A call never throws: a refusal, an outage and a network error all come back as { ok: false }, so
// a screen keeps what the person typed and shows the reason.
//
// Bindings are sent as ids only ({ kind: 'role', roleId } | { kind: 'org_unit', orgUnitId }): the name of an
// office is never stored, so renaming one in the kernel cannot change what a track is bound to.
import type { BindingSelection, TrackCard } from './track-card'

export type CallResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; reason?: string }

type Fetch = typeof fetch

const UNAVAILABLE = 'handover_unavailable'

async function call<T>(fetcher: Fetch, method: string, url: string, body?: unknown): Promise<CallResult<T>> {
  let res: Response
  try {
    res = await fetcher(url, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    return { ok: false, status: 0, code: UNAVAILABLE }
  }
  let payload: unknown
  try {
    payload = await res.json()
  } catch {
    payload = undefined
  }
  const record = payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  if (res.ok && 'data' in record) return { ok: true, data: record.data as T }
  // the answer of a route that wants a new sign-in first names a `code`, not an `error`
  if (res.status === 403 && record.code === 'SIGN_IN_AGAIN') return { ok: false, status: 403, code: record.code }
  const code = typeof record.error === 'string' ? record.error : UNAVAILABLE
  const reason = typeof record.reason === 'string' ? record.reason : undefined
  return { ok: false, status: res.status, code, ...(reason ? { reason } : {}) }
}

const track = (id: string): string => `/api/handover/tracks/${encodeURIComponent(id)}`

/** The leaf's track as the routes answer (the screens re-read through their load, so only the id matters). */
export type TrackAnswer = Pick<TrackCard, 'id'> & Record<string, unknown>

export interface SectionAnswer {
  id: string
  title: string
  body: string | null
}

export function createTrackClient(fetcher: Fetch = (...args) => fetch(...args)) {
  return {
    saveSection: (trackId: string, sectionId: string, patch: { body?: string | null; title?: string }) =>
      call<SectionAnswer>(fetcher, 'PATCH', `${track(trackId)}/sections`, { sectionId, ...patch }),
    createSection: (trackId: string, input: { sourceKind: 'guided' | 'free'; sectionType: string; title: string; body?: string | null }) =>
      call<SectionAnswer>(fetcher, 'POST', `${track(trackId)}/sections`, input),
    createTrack: (input: { name: string; description?: string | null; countersignRequired?: boolean; bindings?: BindingSelection[]; modules?: string[] }) =>
      call<TrackAnswer>(fetcher, 'POST', '/api/handover/tracks', input),
    setBindings: (trackId: string, bindings: readonly BindingSelection[]) => call<TrackAnswer>(fetcher, 'PUT', `${track(trackId)}/bindings`, { bindings }),
    setModules: (trackId: string, modules: readonly string[]) => call<TrackAnswer>(fetcher, 'PUT', `${track(trackId)}/modules`, { modules }),
    setCountersign: (trackId: string, countersignRequired: boolean) => call<TrackAnswer>(fetcher, 'PATCH', track(trackId), { countersignRequired }),
    archive: (trackId: string) => call<TrackAnswer>(fetcher, 'POST', `${track(trackId)}/archive`),
  }
}

export type TrackClient = ReturnType<typeof createTrackClient>
