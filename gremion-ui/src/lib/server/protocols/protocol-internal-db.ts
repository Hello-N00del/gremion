// The internal part of the minutes: plain text beside the minutes, for the people of the unit and
// the governance administrators only (governance/visibility.ts, canReadInternalPart). It is in no
// document, PDF or search text and in no answer to anybody else. This is the only file of the app
// that names the table; the customer's full export holds it too.
import { getDb } from '$lib/server/db'
import { getRunner, type PgTransaction } from '$lib/server/db/tx'

export async function readInternalPart(protocolId: string): Promise<string | null> {
  const sql = getDb()
  const [row] = await sql<{ internal_text: string }[]>`
    SELECT internal_text FROM protocol_internal WHERE protocol_id = ${protocolId}`
  return row?.internal_text ?? null
}

/** A sha256 of the internal part, made by the database, or null when there is none. */
export async function internalPartDigest(protocolId: string, tx?: PgTransaction): Promise<string | null> {
  const sql = getRunner(tx, getDb)
  const [row] = await sql<{ digest: string }[]>`
    SELECT encode(sha256(convert_to(internal_text, 'UTF8')), 'hex') AS digest
      FROM protocol_internal WHERE protocol_id = ${protocolId}`
  return row?.digest ?? null
}

export type InternalPartWrite =
  | { readonly refused: 'missing' | 'notDraft' }
  | { readonly refused: null; readonly internalPart: string | null }

/**
 * Stores the internal part as typed, only while the minutes are a draft; a blank text takes it
 * away, and succeeds where there was none. The draft state is read on its own and locked, not
 * taken from the rows the write hits: this waits for a submit or a publish that is under way,
 * and one that starts later waits for this save.
 */
export async function writeInternalPart(protocolId: string, text: string): Promise<InternalPartWrite> {
  return getDb().begin(async (tx): Promise<InternalPartWrite> => {
    const [minutes] = await tx<{ status: string }[]>`SELECT status FROM protocols WHERE id = ${protocolId} FOR SHARE`
    if (!minutes) return { refused: 'missing' }
    if (minutes.status !== 'draft') return { refused: 'notDraft' }
    if (!text.trim()) {
      await tx`DELETE FROM protocol_internal WHERE protocol_id = ${protocolId}`
      return { refused: null, internalPart: null }
    }
    await tx`
      INSERT INTO protocol_internal (protocol_id, internal_text) VALUES (${protocolId}, ${text})
      ON CONFLICT (protocol_id) DO UPDATE SET internal_text = EXCLUDED.internal_text, updated_at = now()`
    return { refused: null, internalPart: text }
  })
}
