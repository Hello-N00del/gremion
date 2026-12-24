import type { MatrixMessage } from '$lib/stores/matrix'

// What stays of a deleted entry: who sent it and when. Everything else it held goes, so the fields are
// named here one by one.
function withoutContent({ eventId, sender, senderDisplayName, type, ts, own }: MatrixMessage): MatrixMessage {
  const entry: MatrixMessage = { eventId, sender, senderDisplayName, type, ts, body: '', deleted: true }
  return own === undefined ? entry : { ...entry, own }
}

// Oldest first. Entries of the same time keep their order, so one already in the list stays before one
// that is added, and one without a time stays behind the entry it follows.
function inTimeOrder(entries: MatrixMessage[]): MatrixMessage[] {
  let time = 0
  return entries
    .map((entry) => {
      if (entry.ts > 0) time = entry.ts
      return { entry, time }
    })
    .sort((a, b) => a.time - b.time)
    .map(({ entry }) => entry)
}

/**
 * Puts entries into a room's list; the stream, the history and a confirmed deletion all come through
 * here. The result holds every event once, in time order with the newest last. Deleted wins: a copy
 * marked deleted takes the place of the whole entry, a live copy never replaces a deleted one, and any
 * other known entry stays as it is. `redactions` names deleted events; one that is not in the list is
 * ignored.
 */
export function mergeMessages(
  loaded: MatrixMessage[],
  incoming: MatrixMessage[],
  redactions: Iterable<string> = []
): MatrixMessage[] {
  const byId = new Map(loaded.map((entry) => [entry.eventId, entry]))
  for (const entry of incoming) {
    const known = byId.get(entry.eventId)
    if (!known || (entry.deleted && !known.deleted)) byId.set(entry.eventId, entry)
  }
  for (const eventId of redactions) {
    const entry = byId.get(eventId)
    if (entry && !entry.deleted) byId.set(eventId, withoutContent(entry))
  }
  return inTimeOrder([...byId.values()])
}
