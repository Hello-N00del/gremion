// The module names, notes and service lines a person reads on the system status page and on the
// "module not active" page, in the language of the page.
//
// A manifest keeps its `status` text as German literals (it is data a module ships, and tests pin it).
// Like nav-localize.ts for the rail, the text is translated where it is shown: by module id, from the
// catalogue, and a module that has no entry here (a vertical's own module) shows the text it ships.
//
// Every entry is a function read when the text is asked for, never a ready string: a table of strings
// built at import time would be fixed in the language of whoever loaded the module first.
import { m } from '$lib/i18n/paraglide/messages.js'

type Text = () => string

const LABELS: Readonly<Record<string, Text>> = {
  core: () => m['module.label.core'](),
  governance: () => m['module.label.governance'](),
  board: () => m['module.label.board'](),
  calendar: () => m['module.label.calendar'](),
  content: () => m['module.label.content'](),
  elections: () => m['module.label.elections'](),
  files: () => m['module.label.files'](),
  finance: () => m['module.label.finance'](),
  handover: () => m['module.label.handover'](),
  messages: () => m['module.label.messages'](),
  newsletter: () => m['module.label.newsletter'](),
  vault: () => m['module.label.vault'](),
  votes: () => m['module.label.votes'](),
}

const NOTES: Readonly<Record<string, Text>> = {
  core: () => m['module.note.core'](),
  governance: () => m['module.note.governance'](),
  board: () => m['module.note.board'](),
  content: () => m['module.note.content'](),
  files: () => m['module.note.files'](),
  messages: () => m['module.note.messages'](),
  newsletter: () => m['module.note.newsletter'](),
  vault: () => m['module.note.vault'](),
}

const SERVICES: Readonly<Record<string, Text>> = {
  core: () => m['module.service.core'](),
  governance: () => m['module.service.governance'](),
}

const pick = (table: Readonly<Record<string, Text>>, id: string, shipped: string): string =>
  Object.hasOwn(table, id) ? table[id]!() : shipped

/** The module's display name; `shipped` is the manifest's own text, shown for a module without an entry. */
export const moduleLabel = (id: string, shipped: string): string => pick(LABELS, id, shipped)

/** The one-line note under the module's name. */
export const moduleNote = (id: string, shipped: string): string => pick(NOTES, id, shipped)

/** The service line of the module card. */
export const moduleService = (id: string, shipped: string): string => pick(SERVICES, id, shipped)
