// modules/handover/app/lib/handover/meta.ts
//
// The fixed vocabularies of the handover module and the catalogue text each value reads: the four states of a
// handover, the parties who sign, the section types of a track's playbook, the states of an item of the
// completeness gate and the error codes the leaf answers with. They mirror the leaf (modules/handover) and carry
// no text of their own: a label is looked up in the catalogue (handover.*) in the language of the request, so
// no German is written here. Client-safe.
import { m } from '$lib/i18n/paraglide/messages.js'

type Text = () => string

export const HANDOVER_STATES = ['PREPARING', 'READY', 'HANDOFF', 'SIGNED'] as const
export type HandoverState = (typeof HANDOVER_STATES)[number]

export const PARTY_KINDS = ['outgoing', 'incoming', 'witness', 'countersign'] as const
export type PartyKind = (typeof PARTY_KINDS)[number]

/** Guided sections of a playbook: the person fills a prepared question. */
export const GUIDED_SECTION_TYPES = ['contacts', 'recurring_obligations', 'open_threads', 'where_things_live', 'access_credentials', 'lessons_learned'] as const
/** The one type of a free section. */
export const FREE_SECTION_TYPE = 'custom'
/** Sections a module answers for (the `<module>:handover-section` providers): board, minutes, calendar, files. */
export const MODULE_SECTION_TYPES = ['open_cards', 'open_action_items', 'resolutions_in_term', 'upcoming_events', 'unit_folder'] as const
export type SectionType = (typeof GUIDED_SECTION_TYPES)[number] | typeof FREE_SECTION_TYPE | (typeof MODULE_SECTION_TYPES)[number]
/** Every section type, guided first, then the free one, then the module ones. */
export const ALL_SECTION_TYPES: readonly SectionType[] = [...GUIDED_SECTION_TYPES, FREE_SECTION_TYPE, ...MODULE_SECTION_TYPES]

export const GATE_ITEM_STATES = ['filled', 'gap', 'open'] as const
export type GateItemState = (typeof GATE_ITEM_STATES)[number]

/** The error codes of the leaf (and of this app half's own refusals) that have a message of their own. */
export const HANDOVER_ERROR_CODES = [
  'looks_like_secret',
  'signatories_locked',
  'frozen',
  'not_frozen',
  'audit_mismatch',
  'gate_open',
  'floor_not_met',
  'same_person',
  'section_limit',
  'invalid_transition',
  'not_found',
  'forbidden',
  'step_up_required',
  'tenant_not_provisioned',
  'schema_not_current',
  'tenant_unavailable',
  // the track routes (U8): a refusal of the leaf passed on, a refusal of the service, an outage
  'binding_exists',
  'key_exists',
  'too_long',
  'invalid_input',
  'invalid_section',
  'track_archived',
  'unknown_role',
  'unknown_org_unit',
  'handover_unavailable',
  // the event routes (U9): leaf refusals passed on, the app's own
  'floor_unreachable',
  'wrong_state',
  'event_open',
  'audit_pending',
  'outgoing_required',
  'capacity_required',
  'countersign_required',
  'too_many_countersign',
  'too_many_signatories',
  'duplicate_signatory',
  'name_required',
  'invalid_gap_code',
  'gap_target_ambiguous',
  'question_required',
  'answer_required',
  'text_too_long',
  'invalid_step_up',
  'not_signatory',
  'finalize_required',
  'invalid_term_end',
  'step_not_found',
  'no_successor_required',
] as const

const STATE: Readonly<Record<HandoverState, Text>> = {
  PREPARING: () => m['handover.state.preparing'](),
  READY: () => m['handover.state.ready'](),
  HANDOFF: () => m['handover.state.handoff'](),
  SIGNED: () => m['handover.state.signed'](),
}

const PARTY: Readonly<Record<PartyKind, Text>> = {
  outgoing: () => m['handover.party.outgoing'](),
  incoming: () => m['handover.party.incoming'](),
  witness: () => m['handover.party.witness'](),
  countersign: () => m['handover.party.countersign'](),
}

const SECTION: Readonly<Record<SectionType, Text>> = {
  contacts: () => m['handover.section.contacts'](),
  recurring_obligations: () => m['handover.section.recurring_obligations'](),
  open_threads: () => m['handover.section.open_threads'](),
  where_things_live: () => m['handover.section.where_things_live'](),
  access_credentials: () => m['handover.section.access_credentials'](),
  lessons_learned: () => m['handover.section.lessons_learned'](),
  custom: () => m['handover.section.custom'](),
  open_cards: () => m['handover.section.open_cards'](),
  open_action_items: () => m['handover.section.open_action_items'](),
  resolutions_in_term: () => m['handover.section.resolutions_in_term'](),
  upcoming_events: () => m['handover.section.upcoming_events'](),
  unit_folder: () => m['handover.section.unit_folder'](),
}

const GATE_STATE: Readonly<Record<GateItemState, Text>> = {
  filled: () => m['handover.gate.state.filled'](),
  gap: () => m['handover.gate.state.gap'](),
  open: () => m['handover.gate.state.open'](),
}

const ERROR: Readonly<Record<string, Text>> = {
  unknown: () => m['handover.error.unknown'](),
  looks_like_secret: () => m['handover.error.looks_like_secret'](),
  signatories_locked: () => m['handover.error.signatories_locked'](),
  frozen: () => m['handover.error.frozen'](),
  not_frozen: () => m['handover.error.not_frozen'](),
  audit_mismatch: () => m['handover.error.audit_mismatch'](),
  gate_open: () => m['handover.error.gate_open'](),
  floor_not_met: () => m['handover.error.floor_not_met'](),
  same_person: () => m['handover.error.same_person'](),
  section_limit: () => m['handover.error.section_limit']({ max: 30 }),
  invalid_transition: () => m['handover.error.invalid_transition'](),
  not_found: () => m['handover.error.not_found'](),
  forbidden: () => m['handover.error.forbidden'](),
  step_up_required: () => m['handover.error.step_up_required'](),
  tenant_not_provisioned: () => m['handover.error.tenant_not_provisioned'](),
  schema_not_current: () => m['handover.error.schema_not_current'](),
  tenant_unavailable: () => m['handover.error.tenant_unavailable'](),
  binding_exists: () => m['handover.error.binding_exists'](),
  key_exists: () => m['handover.error.key_exists'](),
  too_long: () => m['handover.error.too_long'](),
  invalid_input: () => m['handover.error.invalid_input'](),
  invalid_section: () => m['handover.error.invalid_section'](),
  track_archived: () => m['handover.error.track_archived'](),
  unknown_role: () => m['handover.error.unknown_role'](),
  unknown_org_unit: () => m['handover.error.unknown_org_unit'](),
  handover_unavailable: () => m['handover.error.handover_unavailable'](),
  floor_unreachable: () => m['handover.error.floor_unreachable'](),
  wrong_state: () => m['handover.error.wrong_state'](),
  event_open: () => m['handover.error.event_open'](),
  audit_pending: () => m['handover.error.audit_pending'](),
  outgoing_required: () => m['handover.error.outgoing_required'](),
  capacity_required: () => m['handover.error.capacity_required'](),
  countersign_required: () => m['handover.error.countersign_required'](),
  too_many_countersign: () => m['handover.error.too_many_countersign'](),
  too_many_signatories: () => m['handover.error.too_many_signatories'](),
  duplicate_signatory: () => m['handover.error.duplicate_signatory'](),
  name_required: () => m['handover.error.name_required'](),
  invalid_gap_code: () => m['handover.error.invalid_gap_code'](),
  gap_target_ambiguous: () => m['handover.error.gap_target_ambiguous'](),
  question_required: () => m['handover.error.question_required'](),
  answer_required: () => m['handover.error.answer_required'](),
  text_too_long: () => m['handover.error.text_too_long'](),
  invalid_step_up: () => m['handover.error.invalid_step_up'](),
  not_signatory: () => m['handover.error.not_signatory'](),
  finalize_required: () => m['handover.error.finalize_required'](),
  invalid_term_end: () => m['handover.error.invalid_term_end'](),
  step_not_found: () => m['handover.error.step_not_found'](),
  no_successor_required: () => m['handover.error.no_successor_required'](),
}

export function isHandoverState(value: unknown): value is HandoverState {
  return typeof value === 'string' && (HANDOVER_STATES as readonly string[]).includes(value)
}

export const stateLabel = (state: HandoverState): string => STATE[state]()
export const partyLabel = (kind: PartyKind): string => PARTY[kind]()
export const sectionLabel = (type: SectionType): string => SECTION[type]()
export const gateStateLabel = (state: GateItemState): string => GATE_STATE[state]()

/** The message for a leaf error code; a code without a message of its own (or none) gets the generic one, never a raw code. */
export function errorLabel(code: string | undefined): string {
  // the signing route writes its step-up refusal in capitals (STEP_UP_REQUIRED, the form the other routes of the app use)
  const key = code === 'STEP_UP_REQUIRED' ? 'step_up_required' : code
  return key !== undefined && Object.hasOwn(ERROR, key) ? ERROR[key]!() : ERROR.unknown!()
}
