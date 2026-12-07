// Which modules cannot run on THIS install, and why: the single source for the module lists of the control panel
// (a customer's page, its enable action, the create form) and of the customer app (Settings > Module). No page keeps a
// list of its own.
//
// Neither image depends on a workspace package or reads a repository file at run time, so the platform's facts are one
// table here, one row per module of the catalogue (modules/<id>). Every column is a fact that is stated somewhere else,
// and the test next to this file pins each column against that place, so a change there fails CI until this table
// follows:
//   deployable   the module has a service on this install: the `pilot` flag of infra/host/module-profiles.json
//   appHalf      the module has an app half: modules/<id>/app exists
//   heldOff      pinned off in the customer app: gremion-ui/src/lib/modules/held-off.ts
//   deniedByGate refused by name when a request is checked: the deny list of the provisioning gate
//                (DENY_REASONS in the panel, DENIED_BY_NAME in the customer app)
// "Cannot run" is derived from the columns, never written per module: a module without an app half, a held-off
// module, a module the gate refuses by name, or a module without a service is unavailable. A module that is not
// in the table is not claimed unavailable: the executor's gate still decides for it.
//
// A customer on a further customer host of the install (a secondary host) may have only the modules the install
// allows there: the caller that knows the customer's host passes the allowed ids as `secondaryHostModules`, and any
// other module is unavailable for that customer. Without it the answer is the install-wide one.
//
// Pure and import-free. gremion-ui/src/lib/modules/availability.ts and apps/control-panel/src/lib/module-availability.ts
// are byte-identical copies (the two images share no package); the test fails when they differ, so the panel and the
// customer app cannot disagree about which module cannot run.

/** The heading shown over the reason, and the start of a refusal text. */
export const UNAVAILABLE_LABEL = 'Auf dieser Installation nicht verfügbar'

export interface ModuleFacts {
  deployable: boolean
  appHalf: boolean
  heldOff: boolean
  deniedByGate: boolean
}

const facts = (deployable: boolean, appHalf: boolean, heldOff = false, deniedByGate = false): ModuleFacts => ({ deployable, appHalf, heldOff, deniedByGate })

export const MODULE_FACTS: Readonly<Record<string, ModuleFacts>> = Object.freeze({
  board: facts(true, true),
  calendar: facts(true, true),
  content: facts(true, true),
  elections: facts(false, true, true),
  files: facts(true, true),
  finance: facts(false, false),
  handover: facts(false, false),
  messaging: facts(true, true),
  publishing: facts(true, true),
  vault: facts(false, true, false, true),
  votes: facts(true, true),
})

/**
 * Why a module cannot run, as a stable code next to the German line, so a page that speaks another language (Settings >
 * Module of the customer app) keeps its own text per code and never re-derives the cause.
 *   no-app                 there is no application for the module yet (not released)
 *   held-off               held off in the pilot, and the service is part of this install
 *   held-off-no-service    held off in the pilot, and the service is not part of this install
 *   held-back              refused by name in the pilot, and the service is part of this install
 *   held-back-no-service   refused by name in the pilot, and the service is not part of this install
 *   no-service             the install runs no service for it
 *   secondary-host         the customer's host is a secondary one and the install does not allow the module there
 */
export const UNAVAILABLE_CODES = ['no-app', 'held-off', 'held-off-no-service', 'held-back', 'held-back-no-service', 'no-service', 'secondary-host'] as const
export type UnavailableCode = (typeof UNAVAILABLE_CODES)[number]

export interface Unavailability {
  label: string
  code: UnavailableCode
  /** One German line in plain words. */
  reason: string
}

/**
 * Why `id` (a catalogue module key) cannot run on this install, or null when nothing here says it cannot.
 * `secondaryHostModules`: for a customer on a secondary host, the module ids the install allows there; omitted (or
 * null) for a customer on the install's own host.
 */
export function moduleUnavailability(id: string, secondaryHostModules?: readonly string[] | null): Unavailability | null {
  if (!Object.hasOwn(MODULE_FACTS, id)) return null
  const f = MODULE_FACTS[id]!
  const found: { code: UnavailableCode; reason: string } | null = !f.appHalf
    ? { code: 'no-app', reason: 'Es gibt noch keine Anwendung für dieses Modul.' }
    : f.heldOff
      ? f.deployable
        ? { code: 'held-off', reason: 'Das Modul ist im Pilotbetrieb abgeschaltet.' }
        : { code: 'held-off-no-service', reason: 'Das Modul ist im Pilotbetrieb abgeschaltet; der Dienst dafür gehört nicht zu dieser Installation.' }
      : f.deniedByGate
        ? f.deployable
          ? { code: 'held-back', reason: 'Das Modul bleibt im Pilotbetrieb abgeschaltet.' }
          : { code: 'held-back-no-service', reason: 'Das Modul bleibt im Pilotbetrieb abgeschaltet und hat auf dieser Installation noch keinen Dienst.' }
        : !f.deployable
          ? { code: 'no-service', reason: 'Auf dieser Installation läuft dafür kein Dienst.' }
          : secondaryHostModules && !secondaryHostModules.includes(id)
            ? { code: 'secondary-host', reason: 'Dieser Mandant läuft auf einem zusätzlichen Host; dort ist das Modul für diese Installation nicht freigegeben.' }
            : null
  return found === null ? null : { label: UNAVAILABLE_LABEL, ...found }
}
