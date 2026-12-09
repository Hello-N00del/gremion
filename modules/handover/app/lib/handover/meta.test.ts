// The fixed vocabularies of the handover module (states, parties, section types, gate states, error
// codes) and the catalogue key each one reads. A value without a text is a hole a person would see as a
// raw key, so every one is checked against both catalogues.
import { describe, expect, it } from 'vitest'
import de from '$lib/i18n/messages/de.json'
import en from '$lib/i18n/messages/en.json'
import {
  ALL_SECTION_TYPES,
  FREE_SECTION_TYPE,
  GATE_ITEM_STATES,
  GUIDED_SECTION_TYPES,
  HANDOVER_ERROR_CODES,
  HANDOVER_STATES,
  MODULE_SECTION_TYPES,
  PARTY_KINDS,
  errorLabel,
  gateStateLabel,
  isHandoverState,
  partyLabel,
  sectionLabel,
  stateLabel,
} from './meta'

const cat = { de, en } as Record<'de' | 'en', Record<string, string>>

describe('the vocabularies', () => {
  it('match the leaf: four states, four parties, the section types the playbook accepts', () => {
    expect([...HANDOVER_STATES]).toEqual(['PREPARING', 'READY', 'HANDOFF', 'SIGNED'])
    expect([...PARTY_KINDS]).toEqual(['outgoing', 'incoming', 'witness', 'countersign'])
    expect([...GUIDED_SECTION_TYPES]).toEqual(['contacts', 'recurring_obligations', 'open_threads', 'where_things_live', 'access_credentials', 'lessons_learned'])
    expect(FREE_SECTION_TYPE).toBe('custom')
    expect([...MODULE_SECTION_TYPES]).toEqual(['open_cards', 'open_action_items', 'resolutions_in_term', 'upcoming_events', 'unit_folder'])
    expect([...GATE_ITEM_STATES]).toEqual(['filled', 'gap', 'open'])
  })

  it('isHandoverState accepts the four states and nothing else', () => {
    for (const s of HANDOVER_STATES) expect(isHandoverState(s)).toBe(true)
    for (const v of ['preparing', 'DONE', '', null, undefined, 3, {}]) expect(isHandoverState(v)).toBe(false)
  })
})

describe('every value has a text in German and English', () => {
  it('state, party, section and gate state labels are non-empty and not the raw value', () => {
    for (const label of [
      ...HANDOVER_STATES.map(stateLabel),
      ...PARTY_KINDS.map(partyLabel),
      ...ALL_SECTION_TYPES.map(sectionLabel),
      ...GATE_ITEM_STATES.map(gateStateLabel),
    ]) {
      expect(label).toMatch(/\S/)
      expect(label).not.toMatch(/^handover\./)
    }
  })

  it('every error code has its own message, and an unknown code falls back to the generic one', () => {
    for (const code of HANDOVER_ERROR_CODES) {
      expect(errorLabel(code)).toMatch(/\S/)
      for (const locale of ['de', 'en'] as const) expect(cat[locale][`handover.error.${code}`], `${locale} ${code}`).toMatch(/\S/)
    }
    expect(errorLabel('no_such_code')).toBe(errorLabel('unknown'))
    expect(errorLabel(undefined)).toBe(errorLabel('unknown'))
  })

  // Every code the track routes can answer a person with (leaf refusals passed on, the service's own and the
  // 503/502 outage code): a code without a message here would show the generic text where a specific one exists.
  const TRACK_ROUTE_CODES = [
    'binding_exists',
    'key_exists',
    'too_long',
    'invalid_input',
    'invalid_section',
    'track_archived',
    'unknown_role',
    'unknown_org_unit',
    'looks_like_secret',
    'handover_unavailable',
  ]

  it('every code the track routes answer has a message of its own, in both languages, never the generic one', () => {
    for (const code of TRACK_ROUTE_CODES) {
      expect(HANDOVER_ERROR_CODES, code).toContain(code)
      expect(errorLabel(code), code).not.toBe(errorLabel('unknown'))
      for (const locale of ['de', 'en'] as const) expect(cat[locale][`handover.error.${code}`], `${locale} ${code}`).toMatch(/\S/)
    }
  })

  // Every code the event routes can answer a person with (leaf refusals passed on, the app's own).
  const EVENT_ROUTE_CODES = [
    'signatories_locked',
    'gate_open',
    'floor_unreachable',
    'floor_not_met',
    'wrong_state',
    'event_open',
    'audit_pending',
    'audit_mismatch',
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
    'same_person',
    'frozen',
    'not_frozen',
    'invalid_transition',
  ]

  it('every code the event routes answer has a message of its own, in both languages, never the generic one', () => {
    for (const code of EVENT_ROUTE_CODES) {
      expect(HANDOVER_ERROR_CODES, code).toContain(code)
      expect(errorLabel(code), code).not.toBe(errorLabel('unknown'))
      for (const locale of ['de', 'en'] as const) expect(cat[locale][`handover.error.${code}`], `${locale} ${code}`).toMatch(/\S/)
    }
  })

  it('the step-up refusal is written in capitals by the signing route and still reads as the step-up text', () => {
    expect(errorLabel('STEP_UP_REQUIRED')).toBe(errorLabel('step_up_required'))
    expect(errorLabel('STEP_UP_REQUIRED')).not.toBe(errorLabel('unknown'))
  })

  it('every state, party, section type and gate state names a key that exists in both catalogues', () => {
    const keys = [
      ...HANDOVER_STATES.map((s) => `handover.state.${s.toLowerCase()}`),
      ...PARTY_KINDS.map((p) => `handover.party.${p}`),
      ...ALL_SECTION_TYPES.map((t) => `handover.section.${t}`),
      ...GATE_ITEM_STATES.map((g) => `handover.gate.state.${g}`),
    ]
    for (const locale of ['de', 'en'] as const) for (const k of keys) expect(cat[locale][k], `${locale} ${k}`).toMatch(/\S/)
  })
})
