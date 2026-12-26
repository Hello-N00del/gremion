// "Neuer Mandant" (FLOW-OPS-001 A-D, Q6; TASK-043d D7/D8/D9). The panel writes a
// REQUEST (plt.submit_provisioning_request) and nothing else; the host-side
// executor verifies the operator's signed sign-in again and runs the create.
// Disabled -- visibly, with the reason -- when no platform database, no queue
// executor or no fresh executor heartbeat exists (A9). The form never names a
// host path: slug, host, two administrators, the first body, the brand and
// the module checkboxes (no module ticked by default).
import { randomUUID } from 'node:crypto'
import { error, fail, redirect } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { evidenceFromRequest } from '$lib/server/auth'
import { loadConfig, newCustomerDisabledReason, type PanelConfig } from '$lib/server/config'
import { priorStructures } from '$lib/server/customer-request'
import { platformDb } from '$lib/server/customers'
import { expectedHost, secondaryHosts, secondaryModules } from '$lib/server/host-class'
import { createArgs, heartbeatAgeSeconds, jsonbTextBytes, listModuleChoices, MAX_ARGS_BYTES, reservedHostCheck, submitCreate, SubmitRefused, validateNewCustomer, type ModuleChoice, type NewCustomerInput } from '$lib/server/requests'
import { chooseForAll, readStructureForm, SINGLE, startUnread, structureForCreate, structureView, takeOver, usablePriors, type Issue, type Priors, type StructureForm } from '$lib/server/structure-form'
import { VERTICALS } from '$lib/server/verticals'
import { normalizeStructureName } from '$lib/structure-rules'
import type { Actions, PageServerLoad } from './$types'

/** A text field, trimmed; a file part or an absent field is the empty string (never "[object File]"). */
function textField(form: FormData, key: string): string {
  const v = form.get(key)
  return typeof v === 'string' ? v.trim() : ''
}

/**
 * A month select, as a number. Absent or empty is undefined (no months: an older client); anything that
 * is not whole digits is NaN, which validateNewCustomer refuses (never silently turned into a month).
 */
function monthField(form: FormData, key: string): number | undefined {
  const v = textField(form, key)
  if (v === '') return undefined
  return /^\d{1,2}$/.test(v) ? Number(v) : Number.NaN
}

/** The size of a request with committees, in the operator's words, or null where the database takes it. */
function tooLarge(input: NewCustomerInput): string | null {
  const args = createArgs(input)
  const bytes = jsonbTextBytes(args)
  if (bytes <= MAX_ARGS_BYTES) return null
  const s = input.structure as { units: unknown[]; offices: unknown[] }
  return `Die Anfrage ist zu groß: ${bytes} Bytes, höchstens ${MAX_ARGS_BYTES}. Davon die Struktur ${jsonbTextBytes(s)} Bytes (${s.units.length} Gremien, ${s.offices.length} Ämter) und die DPIA-Angaben ${jsonbTextBytes(args.dpia)} Bytes. Bitte Namen und Titel kürzen oder Gremien und Ämter weglassen und später in der App anlegen.`
}

/**
 * The reason "Neuer Mandant" is disabled, read now (heartbeat included), the modules to offer, and the committees of
 * earlier creation requests (null: that read failed, which is not the same as there being none).
 */
async function situation(c: PanelConfig) {
  const p = platformDb(c)
  let age: number | null = null
  let modules: ModuleChoice[] = []
  if (p) {
    try {
      age = await heartbeatAgeSeconds(p)
      modules = await listModuleChoices(p)
    } catch (err) {
      const e = err as { code?: string; message?: string }
      console.error(`[control-panel] Neuer Mandant: platform database not readable: ${e?.code ?? 'no-sqlstate'}: ${e?.message ?? String(err)}`)
    }
  }
  // on its own: without these only the starting points "Wie bei Mandant X" are missing, the form works
  let priors: Priors = []
  if (p) {
    try {
      priors = await priorStructures(p)
    } catch (err) {
      const e = err as { code?: string }
      console.error(`[control-panel] Neuer Mandant: earlier creation requests not readable: ${e?.code ?? 'no-sqlstate'}`)
      priors = null
    }
  }
  return { disabled: newCustomerDisabledReason(c, age), modules, priors }
}

export const load: PageServerLoad = async () => {
  const r = loadConfig(env)
  if (!r.ok) error(503, 'the control panel is not configured')
  const s = await situation(r.config)
  // the idempotency key of THIS form: a re-post of it never writes a second row
  const starts = [
    { id: SINGLE, label: 'Nur ein Gremium (wie bisher)' },
    { id: 'empty', label: 'Leer' },
    ...VERTICALS,
    ...usablePriors(s.priors ?? []).map((slug) => ({ id: `like:${slug}`, label: `Wie bei Mandant ${slug}` })),
  ]
  return { disabled: s.disabled, modules: s.modules, starts, priorsUnread: s.priors === null, key: randomUUID(), expectedHost: expectedHost(env), secondaryHosts: secondaryHosts(env), secondaryModules: secondaryModules(env) }
}

export const actions: Actions = {
  default: async ({ request, locals }) => {
    const r = loadConfig(env)
    if (!r.ok) error(503, 'the control panel is not configured')
    if (!locals.operator) error(403, 'not signed in through the ops realm')
    const s = await situation(r.config)
    const p = platformDb(r.config)
    const disabled = s.disabled ?? (p ? null : newCustomerDisabledReason(r.config, null))
    // read whatever creation's state is: every answer brings back what was typed
    const form = await request.formData()
    const enable = form.getAll('enable').filter((v): v is string => typeof v === 'string')
    const dpia: NewCustomerInput['dpia'] = {}
    // an explicit ja/nein per module: anything but yes/no stays null and is refused by validateNewCustomer
    // answers for every offered module, ticked or not, so a failed submit re-renders them all
    for (const id of new Set([...enable, ...s.modules.map((m) => m.id)])) {
      const answer = textField(form, `dpia_${id}`)
      dpia[id] = { requiresDpia: answer === 'yes' ? true : answer === 'no' ? false : null, documentRef: textField(form, `dpiaRef_${id}`) }
    }
    const input: NewCustomerInput = {
      slug: textField(form, 'slug'),
      confirmSlug: textField(form, 'confirmSlug'),
      host: textField(form, 'host'),
      itAdmin: textField(form, 'itAdmin'),
      councilAdmin: textField(form, 'councilAdmin'),
      bodyName: textField(form, 'bodyName'),
      brandProduct: textField(form, 'brandProduct'),
      brandOrgShort: textField(form, 'brandOrgShort'),
      termWinterMonth: monthField(form, 'termWinterMonth'),
      termSummerMonth: monthField(form, 'termSummerMonth'),
      enable,
      dpia,
    }
    const key = textField(form, 'key')
    const structure = readStructureForm(form)
    const modules = { chat: enable.includes('messaging'), files: enable.includes('files') }
    // every answer carries what was typed, the committee list and its rows included
    const answer = (errors: Record<string, string>, shown: StructureForm = structure, issues: Issue[] = [], note = '') => ({
      disabled,
      errors,
      values: input,
      key,
      structure: structureView(shown, modules, s.priors),
      issues,
      note,
    })
    // only "Mandant anlegen" creates: every other button, and Enter, which presses "Liste übernehmen", draws the rows
    const intent = textField(form, 'intent')
    if (intent !== 'create') {
      const taken =
        intent === 'all-public' ? chooseForAll(structure, 'all_members') : intent === 'all-closed' ? chooseForAll(structure, 'committee_only') : takeOver(structure, modules, s.priors)
      return answer({}, taken.form, taken.issues, taken.note)
    }
    if (disabled !== null || !p) return fail(409, answer({ form: 'Es wurde nichts angelegt. Die Eingaben stehen noch da: bitte später noch einmal „Mandant anlegen“ drücken.' }))
    const errors = validateNewCustomer(input, undefined, s.modules.filter((m) => m.denied === null).map((m) => m.id), reservedHostCheck(env))
    const wanted = structureForCreate(structure, modules, s.priors)
    let issues = wanted.ok ? [] : wanted.issues
    let submit = input
    if (wanted.ok && wanted.structure) {
      const top = wanted.top!
      if (input.bodyName !== '' && normalizeStructureName(input.bodyName) !== top) {
        errors.bodyName = `Mit einer Struktur ist das erste Gremium die erste Zeile der Liste („${top}“): das Feld leeren oder genauso benennen.`
      }
      submit = { ...input, bodyName: top, structure: wanted.structure }
      const size = tooLarge(submit)
      if (size) issues = [{ field: 'structure-list', text: size }]
    }
    if (issues.length) {
      errors.structure = startUnread(structure.start, s.priors)
        ? 'Der Ausgangspunkt konnte nicht gelesen werden; nichts wurde angelegt.'
        : 'Die Struktur ist noch nicht in Ordnung; nichts wurde angelegt.'
    }
    if (Object.keys(errors).length) return fail(400, answer(errors, structure, issues))
    // the signed sign-in, read server-side from the encrypted session; never sent to the browser
    const evidence = await evidenceFromRequest(request, r.config)
    if (!evidence) return fail(403, answer({ form: 'Die Anmeldung trägt keinen Nachweis (loa2). Bitte neu anmelden.' }))
    try {
      await submitCreate(p, submit, locals.operator.id, key, evidence)
    } catch (err) {
      if (err instanceof SubmitRefused) return fail(err.status, answer({ form: err.message }))
      throw err
    }
    redirect(303, `/customers/${input.slug}`)
  },
}
