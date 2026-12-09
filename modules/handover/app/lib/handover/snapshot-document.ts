// modules/handover/app/lib/handover/snapshot-document.ts
//
// The sealed snapshot's document as the screens, the PDF and the export read it, and the one function that
// narrows what the leaf answers (`SnapshotView.document`, typed unknown) to it. Client-safe.
//
// The leaf freezes the facts of one event (modules/handover/src/store/snapshots.ts, buildDocument) and gives the
// document back with every string leaf replaced by its value. A leaf whose value was erased on request
// (a redaction) comes back as null, so every text here is `string | null`: a reader prints a marker for null,
// never an empty line. A contribution's payload is the stored answer of a module, or the withheld marker when the
// reader may not read the content (contribution-visibility.ts).
//
// The parser is lenient on purpose: a document of a later version with more fields still reads; a missing list is
// empty. It returns null only when the value is no object at all.

export type Text = string | null

export interface SnapshotSection {
  id: Text
  sectionType: Text
  sourceKind: Text
  moduleId: Text
  title: Text
  body: Text
  required: boolean
  sortOrder: number
}

export interface SnapshotSignatory {
  id: Text
  partyKind: Text
  userId: Text
  displayName: Text
  capacity: Text
  stepUpAt: Text
  signedAt: Text
}

export interface SnapshotGap {
  id: Text
  sectionId: Text
  stepKey: Text
  code: Text
  note: Text
  createdBy: Text
  createdAt: Text
}

export interface SnapshotStep {
  moduleId: Text
  stepId: Text
  required: boolean
  completedAt: Text
  completedBy: Text
}

export interface SnapshotQuestion {
  id: Text
  askedBy: Text
  question: Text
  answeredBy: Text
  answer: Text
  createdAt: Text
  answeredAt: Text
}

export interface SnapshotItem {
  id: Text
  title: Text
  detail: Text
  dueDate: Text
  assignee: Text
}

export interface SnapshotContribution {
  moduleId: Text
  sectionType: Text
  status: Text
  fetchedAt: Text
  items: SnapshotItem[]
  totalCount: number
  truncated: boolean
  link: Text
  /** The reader may not read the content of this answer. */
  withheld: boolean
}

export interface SnapshotRetention {
  rowId: Text
  snapshotRowId: Text
  years: number
  anchor: 'term_end' | 'signed_at' | null
  anchorDate: Text
  retainUntil: Text
}

export interface SnapshotDocument {
  v: number
  frozenAt: Text
  track: { id: Text; key: Text; name: Text }
  event: { id: Text; outgoingUserId: Text; incomingUserId: Text; termEnd: Text; createdAt: Text }
  sections: SnapshotSection[]
  signatories: SnapshotSignatory[]
  gaps: SnapshotGap[]
  steps: SnapshotStep[]
  contributions: SnapshotContribution[]
  questions: SnapshotQuestion[]
  retention: SnapshotRetention
  /** The JSON pointers of the string leaves erased on request: null at such a path is "erased", elsewhere it is "empty". */
  redacted: ReadonlySet<string>
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): Text => (typeof v === 'string' ? v : null)
const bool = (v: unknown): boolean => v === true
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : [])
const obj = (v: unknown): Record<string, unknown> => (isObject(v) ? v : {})

function contribution(c: Record<string, unknown>): SnapshotContribution {
  const payload = obj(c.payload)
  const items = list(payload.items).map((i) => ({ id: text(i.id), title: text(i.title), detail: text(i.detail), dueDate: text(i.dueDate), assignee: text(i.assignee) }))
  return {
    moduleId: text(c.moduleId),
    sectionType: text(c.sectionType),
    status: text(c.status),
    fetchedAt: text(c.fetchedAt),
    items,
    totalCount: Math.max(num(payload.totalCount, items.length), items.length),
    truncated: bool(payload.truncated),
    link: text(payload.link),
    withheld: payload.withheld === true,
  }
}

/** One stored contribution of an event ({ moduleId, sectionType, status, fetchedAt, payload }) as the screens read it. */
export function parseContribution(value: unknown): SnapshotContribution {
  return contribution(obj(value))
}

/**
 * The document of a snapshot, or null when `value` is no object. `redactedPaths` are the paths of the snapshot's
 * redactions (SnapshotView.redactions): a text that is null can be empty or erased, and only they tell which.
 */
export function parseSnapshotDocument(value: unknown, redactedPaths: readonly string[] = []): SnapshotDocument | null {
  if (!isObject(value)) return null
  const track = obj(value.track)
  const event = obj(value.event)
  const retention = obj(value.retention)
  const anchor = retention.anchor === 'term_end' || retention.anchor === 'signed_at' ? retention.anchor : null
  return {
    v: num(value.v, 1),
    frozenAt: text(value.frozenAt),
    track: { id: text(track.id), key: text(track.key), name: text(track.name) },
    event: {
      id: text(event.id),
      outgoingUserId: text(event.outgoingUserId),
      incomingUserId: text(event.incomingUserId),
      termEnd: text(event.termEnd),
      createdAt: text(event.createdAt),
    },
    sections: list(value.sections).map((s) => ({
      id: text(s.id),
      sectionType: text(s.sectionType),
      sourceKind: text(s.sourceKind),
      moduleId: text(s.moduleId),
      title: text(s.title),
      body: text(s.body),
      required: bool(s.required),
      sortOrder: num(s.sortOrder, 0),
    })),
    signatories: list(value.signatories).map((s) => ({
      id: text(s.id),
      partyKind: text(s.partyKind),
      userId: text(s.userId),
      displayName: text(s.displayName),
      capacity: text(s.capacity),
      stepUpAt: text(s.stepUpAt),
      signedAt: text(s.signedAt),
    })),
    gaps: list(value.gaps).map((g) => ({
      id: text(g.id),
      sectionId: text(g.sectionId),
      stepKey: text(g.stepKey),
      code: text(g.code),
      note: text(g.note),
      createdBy: text(g.createdBy),
      createdAt: text(g.createdAt),
    })),
    steps: list(value.steps).map((s) => ({
      moduleId: text(s.moduleId),
      stepId: text(s.stepId),
      required: bool(s.required),
      completedAt: text(s.completedAt),
      completedBy: text(s.completedBy),
    })),
    contributions: list(value.contributions).map(contribution),
    questions: list(value.questions).map((q) => ({
      id: text(q.id),
      askedBy: text(q.askedBy),
      question: text(q.question),
      answeredBy: text(q.answeredBy),
      answer: text(q.answer),
      createdAt: text(q.createdAt),
      answeredAt: text(q.answeredAt),
    })),
    retention: {
      rowId: text(retention.rowId),
      snapshotRowId: text(retention.snapshotRowId),
      years: num(retention.years, 0),
      anchor,
      anchorDate: text(retention.anchorDate),
      retainUntil: text(retention.retainUntil),
    },
    redacted: new Set(redactedPaths),
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** The day the retention clock starts from, only when it is a calendar day (it ends up in a file name). */
export function anchorDayOf(doc: Pick<SnapshotDocument, 'retention'>): string | null {
  const d = doc.retention.anchorDate
  if (d === null || !DAY.test(d)) return null
  const t = new Date(`${d}T00:00:00Z`)
  return Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== d ? null : d
}
