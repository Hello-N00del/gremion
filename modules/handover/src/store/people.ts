// modules/handover/src/store/people.ts
//
// The records of a person and their erasure, for the kernel's erasure hook.
//
// A person is named in this database by their user id (event, signatories, gaps, steps, questions,
// contributions, track and section authors) and by their name, which the leaf stores as the display
// name of a signatory. Erasure, all in ONE transaction under the locks of the events it touches:
//   - the user id is replaced by a pseudonym, the same one everywhere (erased-<16 hex of sha256(id)>),
//     so NOT NULL columns stay filled and two erased people stay two people; where a second open event of
//     the same person on one track would collide with the first one (one open event per person and track),
//     the pseudonym of that event carries the first 8 characters of its id;
//   - display names become '[erased]'; a known name inside free text and in stored module contributions
//     is replaced too;
//   - every sealed snapshot value that names the person is redacted through handover_redact_value: the
//     value and its salt go, the commitment, the content hash and the verification stay;
//   - the redaction log's own actor column is pseudonymised through its U1 function.
// A failure anywhere rolls the whole thing back, so a retry starts clean; a second call finds nothing.
//
// Scope of the match (one rule, decided in code below, never in SQL, so the two cannot disagree): a text
// names the person when it IS their id or CONTAINS it (ids of at least 8 characters), when it IS a known
// name (whole value, ignoring case and any run of white space), or when it CONTAINS a known name of two
// or more words: the whole name, words separated by any white space, in any Unicode form, standing apart
// from letters and digits on both sides (and from a hyphen that joins a letter: 'Lisa Meier-Schulz' is
// somebody else than 'Lisa Meier'), with a genitive ending (s, 's) allowed behind it and taken along.
// A single-word name never matches inside a longer text: 'Jan' must not take 'Januar' with it, and a
// redaction cannot be taken back. A known name is a display name the person was entered under as a
// signatory. Two people can share a name: the display name of a sealed signatory is decided by the user
// id stored next to it, never by the name alone (a free text that names a shared name cannot be told
// apart and goes with whoever is erased first).
//
// Where a name is matched: the living texts are all about people, so a name is matched in every one of them. In a
// SEALED snapshot a name is matched only on the paths that can hold text about a person (pathHoldsNames: the track
// name, a section title and body, a gap note, a question, an answer, a capacity, a display name and every string
// inside a stored contribution). A code, an enum, a key, an id or a timestamp that happens to read like somebody's
// name is never redacted by name, because a redaction cannot be taken back. The id is matched on every path.
//
// The caller may add names the leaf cannot know (the name the kernel still holds for the person): at most
// MAX_EXTRA_NAMES, each within LIMITS.name characters.
//
// A bare s behind a name ('Jan Peters' for the known name 'Jan Peter') is ambiguous: a genitive, or another person.
// A text that as a whole is the name plus a bare s is left alone, and when 'Jan Peters' is the known name of another
// signatory the bare s is not taken as a genitive anywhere. The forms with an apostrophe are unambiguous and are taken.
//
// Concurrency: every living text the erasure rewrites is read under a row lock and rewritten from the
// locked text, so an edit or a second erasure that committed first is never undone. The rows are locked
// before the sealed snapshots are scanned, and a freeze share-locks the track and its playbook before it
// reads them: a freeze in flight either sealed the text before the scan (and the scan sees it) or reads
// the erased text after it. Locks are taken in one order everywhere: events, then tracks, sections, and
// the event children, each by id.
import { createHash } from 'node:crypto'
import { HttpError } from '../http/routes/support.js'
import { isPgError, isPseudonym, LIMITS, type Tx } from './events.js'
import type { Sql } from './index.js'
import { redactIn } from './snapshots.js'

export const ERASED_NAME = '[erased]'
const DEADLOCK_ATTEMPTS = 5
const MIN_ID_SUBSTRING = 8
const SCAN_BATCH = 500

export interface ErasureCounts {
  events: number
  signatories: number
  gaps: number
  steps: number
  questions: number
  contributions: number
  tracks: number
  sections: number
  snapshotValuesRedacted: number
  redactionActors: number
}

export interface PersonRecords {
  events: { eventId: string; paths: string[] }[]
}

export function pseudonymOf(userId: string): string {
  return `erased-${createHash('sha256').update(userId).digest('hex').slice(0, 16)}`
}

const emptyCounts = (): ErasureCounts => ({
  events: 0,
  signatories: 0,
  gaps: 0,
  steps: 0,
  questions: 0,
  contributions: 0,
  tracks: 0,
  sections: 0,
  snapshotValuesRedacted: 0,
  redactionActors: 0,
})

function checkSubject(userId: string): string {
  const id = userId.trim()
  if (id === '' || id.length > LIMITS.userId) throw new HttpError(404, 'person_not_found')
  return id
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// A hyphen (hyphen-minus, U+2010, U+2011) that joins a letter on the other side makes a longer name:
// 'Lisa Meier-Schulz' is not 'Lisa Meier', 'Anna-Lisa Meier' is not 'Lisa Meier'. A hyphen with a space or
// nothing behind it joins nothing.
const NOT_BEFORE = '(?<![\\p{L}\\p{N}\\p{M}])(?<!\\p{L}[-\\u2010\\u2011])'
const NOT_AFTER = '(?![\\p{L}\\p{N}\\p{M}])(?![-\\u2010\\u2011]\\p{L})'
/** A genitive behind a name: Mustermanns, Mustermann's (straight or typographic apostrophe), Voss'. */
const GENITIVE = "(?:['’]s?|s)?"
/** The same without the bare s, for a name whose bare-s form is somebody else's name. */
const GENITIVE_APOSTROPHE_ONLY = "(?:['’]s?)?"

/** The most names a caller may add to one erasure, and (LIMITS.name) the longest one. */
export const MAX_EXTRA_NAMES = 10

/** A text in a comparable form: Unicode composed, white space runs collapsed, trimmed, lower case. */
function foldKey(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
}

/** The matching rule for one person, compiled once. */
export interface Matcher {
  id: string
  pseudonym: string
  /** every known name in its folded form: a text that is exactly one of them names the person */
  namesLower: Set<string>
  /** the multi-word names as patterns that need a non-letter, non-digit on both sides */
  phrases: RegExp[]
  /** a multi-word known name plus a bare s, folded: a text that is exactly one of them may be somebody else and stays */
  bareGenitives: Set<string>
  idInText: boolean
}

/**
 * @param otherNames the display names of the OTHER signatories: when one of them is a known name plus a bare s
 *                   ('Jan Peters' next to 'Jan Peter'), that name's bare-s genitive is not taken anywhere.
 */
export function matcherOf(id: string, knownNames: string[], pseudonym: string, otherNames: readonly string[] = []): Matcher {
  const wordsOf = (name: string): string[] => name.normalize('NFC').split(/\s+/).filter((w) => w !== '')
  const others = new Set(otherNames.map(foldKey))
  const bareGenitives = new Set<string>()
  const phrases = knownNames
    .map(wordsOf)
    .filter((words) => words.length >= 2)
    .map((words) => {
      const bare = foldKey(`${words.join(' ')}s`)
      bareGenitives.add(bare)
      const genitive = others.has(bare) ? GENITIVE_APOSTROPHE_ONLY : GENITIVE
      return new RegExp(`${NOT_BEFORE}${words.map(escapeRegExp).join('\\s+')}${genitive}${NOT_AFTER}`, 'giu')
    })
  return { id, pseudonym, namesLower: new Set(knownNames.map(foldKey)), phrases, bareGenitives, idInText: id.length >= MIN_ID_SUBSTRING }
}

const namesId = (text: string, m: Matcher): boolean => text === m.id || (m.idInText && text.includes(m.id))

/** Whether a text names the person: by id, by a known name, or by a known name of two or more words inside it. */
export function namesPerson(text: string, m: Matcher): boolean {
  if (namesId(text, m)) return true
  const folded = foldKey(text)
  if (m.namesLower.has(folded)) return true
  if (m.bareGenitives.has(folded)) return false
  const composed = text.normalize('NFC')
  return m.phrases.some((re) => {
    re.lastIndex = 0
    return re.test(composed)
  })
}

// The paths of a sealed snapshot document (RFC 6901, see ../logic/snapshot.ts) that hold text ABOUT people.
const NAME_PATHS: readonly RegExp[] = [
  /^\/track\/(?:name|description)$/,
  /^\/sections\/\d+\/(?:title|body)$/,
  /^\/gaps\/\d+\/note$/,
  /^\/questions\/\d+\/(?:question|answer)$/,
  /^\/signatories\/\d+\/(?:capacity|displayName)$/,
  /^\/contributions\/\d+\/payload(?:\/|$)/,
]

/** Whether a value of a sealed snapshot at `path` can name a person by name (see the file header). */
export function pathHoldsNames(path: string): boolean {
  return NAME_PATHS.some((re) => re.test(path))
}

/** namesPerson for a sealed value: the id on every path, a name only where the path can hold one. */
export function namesPersonAt(path: string, text: string, m: Matcher): boolean {
  return pathHoldsNames(path) ? namesPerson(text, m) : namesId(text, m)
}

/** The text with the person's id and names replaced; unchanged when it names nobody. */
export function scrubText(text: string, m: Matcher): string {
  if (text === m.id) return m.pseudonym
  const folded = foldKey(text)
  if (m.namesLower.has(folded)) return ERASED_NAME
  if (m.bareGenitives.has(folded)) return text
  const composed = text.normalize('NFC')
  let out = composed
  if (m.idInText) out = out.split(m.id).join(m.pseudonym)
  for (const re of m.phrases) out = out.replace(re, ERASED_NAME)
  return out === composed ? text : out
}

function scrubJson(value: unknown, m: Matcher): unknown {
  if (typeof value === 'string') return scrubText(value, m)
  if (Array.isArray(value)) return value.map((v) => scrubJson(v, m))
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubJson(v, m)]))
  return value
}

/** The names this person is entered under: signatory display names, living and in sealed snapshots. */
async function knownNames(tx: Tx, userId: string): Promise<string[]> {
  const living = await tx<{ n: string }[]>`SELECT DISTINCT display_name AS n FROM handover_event_signatory WHERE user_id = ${userId}`
  const sealed = await tx<{ n: string }[]>`
    SELECT DISTINCT n.value AS n
      FROM handover_snapshot_value u
      JOIN handover_snapshot_value n ON n.snapshot_id = u.snapshot_id AND n.path = regexp_replace(u.path, '/userId$', '/displayName')
     WHERE u.value = ${userId} AND u.path ~ '^/signatories/[0-9]+/userId$' AND n.value IS NOT NULL`
  const all = [...living, ...sealed].map((r) => r.n.trim()).filter((n) => n !== '' && n !== ERASED_NAME)
  return [...new Set(all)].sort((a, b) => b.length - a.length)
}

/** The display names of everybody else: signatories of other user ids, living and in sealed snapshots. */
async function otherSignatoryNames(tx: Tx, userId: string): Promise<string[]> {
  const living = await tx<{ n: string }[]>`SELECT DISTINCT display_name AS n FROM handover_event_signatory WHERE user_id <> ${userId}`
  const sealed = await tx<{ n: string }[]>`
    SELECT DISTINCT n.value AS n
      FROM handover_snapshot_value u
      JOIN handover_snapshot_value n ON n.snapshot_id = u.snapshot_id AND n.path = regexp_replace(u.path, '/userId$', '/displayName')
     WHERE u.value <> ${userId} AND u.path ~ '^/signatories/[0-9]+/userId$' AND n.value IS NOT NULL`
  return [...new Set([...living, ...sealed].map((r) => r.n.trim()).filter((n) => n !== '' && n !== ERASED_NAME))]
}

/** The names a caller added, checked: a list of at most MAX_EXTRA_NAMES texts of at most LIMITS.name characters. Blank and erased names are dropped. */
export function checkExtraNames(names: readonly string[] | null | undefined): string[] {
  if (names === undefined || names === null) return []
  if (names.length > MAX_EXTRA_NAMES) throw new HttpError(422, 'too_many_names', { max: MAX_EXTRA_NAMES })
  for (const n of names) if (n.length > LIMITS.name) throw new HttpError(422, 'text_too_long', { max: LIMITS.name })
  return [...new Set(names.map((n) => n.trim()).filter((n) => n !== '' && n !== ERASED_NAME))]
}

/** The matching rule for one person under `tx`: their known names, the names the caller added, and the names of the others. */
async function matcherFor(tx: Tx, id: string, pseudonym: string, extraNames: readonly string[]): Promise<Matcher> {
  const names = [...new Set([...(await knownNames(tx, id)), ...extraNames])].sort((a, b) => b.length - a.length)
  return matcherOf(id, names, pseudonym, await otherSignatoryNames(tx, id))
}

/** Reads every row of a query in batches; the rows are handed over only after the cursor is closed. */
async function scan<T extends object>(tx: Tx, query: string): Promise<T[]> {
  const out: T[] = []
  for await (const batch of tx.unsafe<T[]>(query).cursor(SCAN_BATCH)) out.push(...batch)
  return out
}

interface SnapshotHit {
  eventId: string
  snapshotId: string
  path: string
}

const SIGNATORY_PARTY_PATH = '^/signatories/[0-9]+/(userId|displayName)$'
const SIGNATORY_NAME_PATH = /^\/signatories\/\d+\/displayName$/

interface SealedRow {
  event_id: string
  snapshot_id: string
  path: string
  value: string
}

const toHit = (r: SealedRow): SnapshotHit => ({ eventId: r.event_id, snapshotId: r.snapshot_id, path: r.path })

/**
 * Snapshot values that name the person, by event and path. Every value but the ids and display names of the
 * signatories is matched inside the cursor loop and only the hits are kept: the sealed values of the whole
 * tenant are never held in memory. The display name of a sealed signatory is decided by the user id stored
 * beside it (when that id is still readable): two people of one name are two people. Those rows are few
 * (at most a handful per event) and are read on their own, because the name sorts before the id it depends on.
 */
async function snapshotHits(tx: Tx, m: Matcher): Promise<SnapshotHit[]> {
  const hits: SnapshotHit[] = []
  const cursor = tx
    .unsafe<SealedRow[]>(
      `SELECT sn.event_id, v.snapshot_id, v.path, v.value
         FROM handover_snapshot_value v JOIN handover_snapshot sn ON sn.id = v.snapshot_id
        WHERE v.value IS NOT NULL AND v.path !~ '${SIGNATORY_PARTY_PATH}'
        ORDER BY sn.event_id, v.path`,
    )
    .cursor(SCAN_BATCH)
  for await (const batch of cursor) for (const r of batch) if (namesPersonAt(r.path, r.value, m)) hits.push(toHit(r))

  const parties = await tx.unsafe<SealedRow[]>(
    `SELECT sn.event_id, v.snapshot_id, v.path, v.value
       FROM handover_snapshot_value v JOIN handover_snapshot sn ON sn.id = v.snapshot_id
      WHERE v.value IS NOT NULL AND v.path ~ '${SIGNATORY_PARTY_PATH}'`,
  )
  const owners = new Map<string, string>()
  for (const r of parties) if (r.path.endsWith('/userId')) owners.set(`${r.snapshot_id} ${r.path}`, r.value)
  for (const r of parties) {
    if (SIGNATORY_NAME_PATH.test(r.path)) {
      const owner = owners.get(`${r.snapshot_id} ${r.path.replace(/displayName$/, 'userId')}`)
      if (owner !== undefined ? owner === m.id : namesPersonAt(r.path, r.value, m)) hits.push(toHit(r))
    } else if (namesPersonAt(r.path, r.value, m)) {
      hits.push(toHit(r))
    }
  }
  return hits.sort((a, b) => (a.eventId !== b.eventId ? (a.eventId < b.eventId ? -1 : 1) : a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

interface TextTable {
  table: string
  columns: readonly string[]
  /** the column holding the event of the row, or null for a row of the playbook */
  event: string | null
  count: keyof ErasureCounts
}

/** In lock order: the playbook (track, then its sections), then what hangs off an event. */
const TEXT_TABLES: readonly TextTable[] = [
  { table: 'handover_track', columns: ['name', 'description'], event: null, count: 'tracks' },
  { table: 'handover_section', columns: ['title', 'body'], event: null, count: 'sections' },
  { table: 'handover_event_gap', columns: ['note'], event: 'event_id', count: 'gaps' },
  { table: 'handover_event_question', columns: ['question', 'answer'], event: 'event_id', count: 'questions' },
  { table: 'handover_event_signatory', columns: ['capacity'], event: 'event_id', count: 'signatories' },
]

interface TextChange {
  table: string
  column: string
  id: string
  eventId: string | null
  count: keyof ErasureCounts
  value: unknown
  json: boolean
}

/**
 * Every free text and stored contribution that names the person, with what it becomes. With `lock` the
 * rows are read FOR UPDATE, by id, and what is returned is computed from the locked (latest committed)
 * text; without it the read is a plain one (candidates, records).
 */
async function textChanges(tx: Tx, m: Matcher, lock: boolean): Promise<TextChange[]> {
  const forUpdate = lock ? 'FOR UPDATE' : ''
  const changes: TextChange[] = []
  for (const src of TEXT_TABLES) {
    const rows = await scan<Record<string, string | null>>(
      tx,
      `SELECT id::text AS id, ${src.event ?? 'NULL::uuid'}::text AS event_id, ${src.columns.join(', ')} FROM ${src.table} ORDER BY id ${forUpdate}`,
    )
    for (const r of rows) {
      for (const column of src.columns) {
        const text = r[column]
        if (text === null || text === undefined) continue
        const out = scrubText(text, m)
        if (out !== text) changes.push({ table: src.table, column, id: r.id as string, eventId: r.event_id ?? null, count: src.count, value: out, json: false })
      }
    }
  }
  const payloads = await scan<{ id: string; event_id: string; payload: unknown }>(
    tx,
    `SELECT id::text AS id, event_id, payload FROM handover_event_contribution WHERE payload IS NOT NULL ORDER BY id ${forUpdate}`,
  )
  for (const r of payloads) {
    const out = scrubJson(r.payload, m)
    if (JSON.stringify(out) !== JSON.stringify(r.payload)) {
      changes.push({ table: 'handover_event_contribution', column: 'payload', id: r.id, eventId: r.event_id, count: 'contributions', value: out, json: true })
    }
  }
  return changes
}

/** Events that hold living records naming the person. */
async function livingEvents(tx: Tx, m: Matcher): Promise<string[]> {
  const rows = await tx<{ id: string }[]>`
    SELECT id FROM handover_event WHERE outgoing_user_id = ${m.id} OR incoming_user_id = ${m.id}
    UNION SELECT event_id FROM handover_event_signatory WHERE user_id = ${m.id}
    UNION SELECT event_id FROM handover_event_gap WHERE created_by = ${m.id}
    UNION SELECT event_id FROM handover_event_step WHERE completed_by = ${m.id}
    UNION SELECT event_id FROM handover_event_question WHERE asked_by = ${m.id} OR answered_by = ${m.id}`
  const ids = new Set(rows.map((r) => r.id))
  for (const c of await textChanges(tx, m, false)) if (c.eventId !== null) ids.add(c.eventId)
  return [...ids]
}

/** What the leaf holds about a person: the events they are in and the snapshot paths that name them. */
export async function personRecords(sql: Sql, userId: string): Promise<PersonRecords> {
  const id = checkSubject(userId)
  if (isPseudonym(id)) return { events: [] }
  return sql.begin('isolation level repeatable read read only', async (tx) => {
    const m = await matcherFor(tx, id, pseudonymOf(id), [])
    const byEvent = new Map<string, string[]>()
    for (const eventId of await livingEvents(tx, m)) byEvent.set(eventId, [])
    for (const h of await snapshotHits(tx, m)) byEvent.set(h.eventId, [...(byEvent.get(h.eventId) ?? []), h.path])
    return {
      events: [...byEvent.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([eventId, paths]) => ({ eventId, paths: paths.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)) })),
    }
  })
}

/**
 * Erases a person. Needs the actor that asked for it (recorded on the redactions). Idempotent and
 * atomic; for an id that is already a pseudonym, or one with no records, every count is 0. `names` are names the caller
 * knows the person by (see MAX_EXTRA_NAMES); they are taken like the display names the leaf holds.
 */
export async function erasePerson(sql: Sql, userId: string, actorId: string, names?: readonly string[] | null): Promise<{ pseudonym: string; counts: ErasureCounts }> {
  const id = checkSubject(userId)
  const actor = actorId.trim()
  if (actor === '' || actor.length > LIMITS.actor) throw new HttpError(400, 'actor_required')
  if (isPseudonym(id)) return { pseudonym: id, counts: emptyCounts() }
  const pseudonym = pseudonymOf(id)
  const extraNames = checkExtraNames(names)

  // The erasure takes many row locks; another writer that takes some of them in another order can make
  // Postgres abort one of the two (40P01). Nothing was written then, so the erasure simply runs again.
  return retryOnDeadlock(() => erase(sql, id, actor, pseudonym, extraNames))
}

async function erase(sql: Sql, id: string, actor: string, pseudonym: string, extraNames: readonly string[]): Promise<{ pseudonym: string; counts: ErasureCounts }> {
  return sql.begin(async (tx) => {
    const counts = emptyCounts()

    // 1. lock every event the person is in, in id order, then look again under the locks
    const first = await matcherFor(tx, id, pseudonym, extraNames)
    const candidates = new Set<string>([...(await livingEvents(tx, first)), ...(await snapshotHits(tx, first)).map((h) => h.eventId)])
    const locked = new Set<string>()
    for (const eventId of [...candidates].sort()) {
      await tx`SELECT 1 FROM handover_event WHERE id = ${eventId} FOR UPDATE`
      locked.add(eventId)
    }
    const m = await matcherFor(tx, id, pseudonym, extraNames)

    // 2. the living texts, under row locks, read from the locked rows. This comes BEFORE the scan of the
    //    sealed snapshots: a freeze that holds the playbook finishes first, and its snapshot is seen below.
    const changes = await textChanges(tx, m, true)

    // 3. the sealed snapshots: redact every value that names the person
    for (const hit of await snapshotHits(tx, m)) {
      if (!locked.has(hit.eventId)) {
        await tx`SELECT 1 FROM handover_event WHERE id = ${hit.eventId} FOR UPDATE`
        locked.add(hit.eventId)
      }
      await redactIn(tx, hit.snapshotId, hit.path, 'person_erasure', actor)
      counts.snapshotValuesRedacted += 1
    }

    // 4. living records: the texts and contributions first (they need the names the next steps erase)
    for (const c of changes) {
      if (c.json) await tx.unsafe(`UPDATE ${c.table} SET ${c.column} = $1::jsonb WHERE id = $2::uuid`, [c.value as never, c.id])
      else await tx.unsafe(`UPDATE ${c.table} SET ${c.column} = $1 WHERE id = $2::uuid`, [c.value as string, c.id])
      counts[c.count] += 1
    }
    // The outgoing id is unique per open event and track. A second open event of the same person on a track
    // whose first one already carries the pseudonym gets the pseudonym plus the start of its own id.
    counts.events = (
      await tx`UPDATE handover_event e
                  SET outgoing_user_id = CASE
                        WHEN e.outgoing_user_id <> ${id} THEN e.outgoing_user_id
                        WHEN e.state <> 'SIGNED' AND EXISTS (
                               SELECT 1 FROM handover_event o
                                WHERE o.track_id = e.track_id AND o.id <> e.id AND o.state <> 'SIGNED' AND o.outgoing_user_id = ${pseudonym}::text)
                          THEN ${pseudonym}::text || '-' || left(e.id::text, 8)
                        ELSE ${pseudonym}::text END,
                      incoming_user_id = CASE WHEN e.incoming_user_id = ${id} THEN ${pseudonym}::text ELSE e.incoming_user_id END,
                      updated_at = now()
                WHERE e.outgoing_user_id = ${id} OR e.incoming_user_id = ${id}`
    ).count
    // The outgoing party of an event carries what the event carries, suffix included: the designation is
    // matched to the event by user id, and saving it again must find the same person.
    counts.signatories += (
      await tx`UPDATE handover_event_signatory g
                  SET user_id = CASE
                        WHEN g.party_kind = 'outgoing' AND starts_with(e.outgoing_user_id, ${pseudonym}::text || '-') THEN e.outgoing_user_id
                        ELSE ${pseudonym}::text END,
                      display_name = ${ERASED_NAME}
                 FROM handover_event e
                WHERE e.id = g.event_id AND g.user_id = ${id}`
    ).count
    counts.steps = (await tx`UPDATE handover_event_step SET completed_by = ${pseudonym} WHERE completed_by = ${id}`).count
    counts.gaps += (await tx`UPDATE handover_event_gap SET created_by = ${pseudonym} WHERE created_by = ${id}`).count
    counts.questions += (await tx`UPDATE handover_event_question SET asked_by = ${pseudonym} WHERE asked_by = ${id}`).count
    counts.questions += (await tx`UPDATE handover_event_question SET answered_by = ${pseudonym} WHERE answered_by = ${id}`).count
    counts.tracks += (await tx`UPDATE handover_track SET created_by = ${pseudonym} WHERE created_by = ${id}`).count
    counts.sections += (await tx`UPDATE handover_section SET updated_by = ${pseudonym} WHERE updated_by = ${id}`).count

    // 5. the redaction log: who asked for a redaction is a person too
    const [n] = await tx<{ n: string }[]>`SELECT public.handover_pseudonymise_redaction_actor(${id}, ${pseudonym})::text AS n`
    counts.redactionActors = Number(n!.n)
    return { pseudonym, counts }
  })
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Runs `run` again when Postgres aborted it as the victim of a deadlock; any other failure is final. */
export async function retryOnDeadlock<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run()
    } catch (err) {
      if (!isPgError(err, '40P01') || attempt >= DEADLOCK_ATTEMPTS) throw err
      await sleep(25 * attempt)
    }
  }
}
