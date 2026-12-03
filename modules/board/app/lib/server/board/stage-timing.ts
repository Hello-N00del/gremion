// Per-stage timing of a card request. A request over SLOW_CARD_REQUEST_MS leaves ONE console.warn
// line with how long each stage took, so a slow card write can be told apart afterwards: the gate
// (session, board lookup, scope), the deck read, the write itself.
//
// The line names the method and the board id and the milliseconds: no person id, no card content.

export const SLOW_CARD_REQUEST_MS = 1000

// The route has no matcher on [id], so the path value is whatever the caller wrote. Only an id-shaped
// value is written to the line; anything else (spaces, line breaks, markup) is named 'invalid'.
const LOGGABLE_ID = /^[A-Za-z0-9_-]{1,64}$/
function loggableBoardId(boardId: string): string {
  return LOGGABLE_ID.test(boardId) ? boardId : 'invalid'
}

export type CardStage = 'gate' | 'deckFor' | 'assignee' | 'write'

/** Runs `fn` as a named stage of the request being timed. A stage run twice adds up. */
export type RunStage = <T>(name: CardStage, fn: () => Promise<T>) => Promise<T>

/**
 * Runs a card request handler body and, when it took longer than the threshold (whether it answered
 * or threw), logs the stage durations. The result and any error pass through unchanged.
 */
export async function timedCardRequest<T>(
  method: string,
  boardId: string,
  run: (stage: RunStage) => Promise<T>,
): Promise<T> {
  const started = Date.now()
  const stages = new Map<CardStage, number>()
  const stage: RunStage = async (name, fn) => {
    const t0 = Date.now()
    try {
      return await fn()
    } finally {
      stages.set(name, (stages.get(name) ?? 0) + (Date.now() - t0))
    }
  }
  try {
    return await run(stage)
  } finally {
    const total = Date.now() - started
    if (total > SLOW_CARD_REQUEST_MS) {
      const parts = [...stages].map(([name, ms]) => `${name}=${ms}ms`).join(' ')
      console.warn(`[board-cards] slow request method=${method} board=${loggableBoardId(boardId)} total=${total}ms ${parts}`.trimEnd())
    }
  }
}
