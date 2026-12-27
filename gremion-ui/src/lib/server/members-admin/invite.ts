// Invitations (user management, U20a; design 7.6): a council admin or a committee admin invites a person by name and address, optionally straight
// into a committee with a standing, an office, roles and the committee admin. Keycloak holds the account, the name and the address; the kernel model
// holds the placement; `member_invite` (migration 0070) holds what was chosen and where the invitation stands, under opaque ids only.
//
// THE ORDER, fixed. Each step can be repeated; a run that stops leaves a `failed` row that the same call (or a resend) completes.
//
//   A. Everything that can be refused beforehand, before the first Keycloak call: the right, the shape, the own address, the committee, the office
//      (held by someone else), the roles and their reach, the basis, the person the model holds under the address, and the FRESH SECOND FACTOR (a
//      committee admin, a privileged role or office, or binding a person who already holds a privileged grant): 401 STEP_UP_REQUIRED, nothing done.
//   B. The account: found by address, else created. A switched-off account or person is refused; nothing here switches anything on (an account a
//      revoke switched off has its own code, so that the person asking knows someone has to switch it on first). An account with
//      a credential is placed directly: no account, no mail, no row. An account without one gets an invitation row. THE CLAIM IS THE ROW INSERT:
//      one open invitation per account (partial unique index). Of two runs at the same moment, or a double click, one gets the row and goes on; the
//      other answers `invite_in_progress` before it writes anything or sends a mail.
//   C. The person (`ensurePerson`), then the choices, checked again at this moment: placement, office, roles (a role or office that is gone is
//      skipped and named). Before each write the row notes the intent, so a write whose answer was lost is found and recorded by the next run,
//      a retry, a resend or a revoke.
//      An invited administrator whose account existed already gets the second factor as a required action on the account, as a new account has it,
//      before the admin grant is given.
//      A placed person is then added to the committee's external systems, as the committee add route does (also for a membership that was there
//      already, so a resend, a resumed run or the same request again repeats it). A system that fails, or that the ledger holds as failed, leaves
//      the placement: the answer warns, and says whether the worker has the add in its queue or only a repeat of the request makes it.
//   D. The realm roles of the person, for every invitee.
//   E. The mail, last. The row notes `sending` before the call and `sent` after it: a run that finds either note does not send again by itself, so
//      one intended send is one mail; a resend is the person asking for another one.
//
// ONE RUN AT A TIME. An invite, a resend, a resumed run and a revoke take the row by the same claim (invite-store.ts): while one holds it the others
// are told `invite_in_progress`, and a run that lost its row stops before its next write or mail.
//
// A DIRECT PLACEMENT of an account with a credential touches an unfinished invitation of that account only when it applies exactly that
// invitation's choices. A membership that is there with another standing is left as it is and named to the caller (`standing_kept`).
//
// WHAT A FAILED STEP ANSWERS: `partial` with the state of each step. The mail goes only when the placement and the roles are complete.
//
// A RESEND serves every open invitation that has not been accepted: pending (a run that died), failed, and applied (sent, the person has no
// credential yet). It applies the stored choices again with the resender's own rights, moves the expiry and counts; past MAX_RESENDS it is refused.
// A REVOKE ends what this invitation placed and nothing else, and switches the account off only when the person has no credential and holds nothing.
// A membership it ends is taken out of the committee's external systems as the committee remove route does, unless the person holds another one.
// On an invitation that is revoked already, a repeat ends what is recorded and looks again for noted writes without an id, counting only records
// made before the revoke took the row: what was made later was given since. A logout a revoke still owes is made up by the repeat.
import { z } from 'zod'
import { isAcceptablePersonName, isPlausibleEmail, normalizeEmail, normalizeName } from '@gremion/member-import'
import { env } from '$env/dynamic/private'
import { LOA, evaluateStepUp } from '$lib/auth/step-up'
import { can } from '$lib/rights/can'
import { loadFacts } from '$lib/rights/load'
import type { RightCheckUser } from '$lib/rights/check'
import type { RightKey, Scope } from '@gremion/rights'
import { addPlacedMember, endPlacedMember } from '$lib/server/governance/provisioning/orchestrator'
import type { ProvisioningReport } from '$lib/server/governance/provisioning/types'
import { getKeycloakAdminClientForCurrentTenant, KcAdminError, KcInviteError, KcUserExistsError, type KcUser, type KeycloakAdminClient } from '$lib/server/keycloak-admin'
import { kernelRightsWrites } from '$lib/server/roster/kernel-rights-writes'
import { KernelWriteError, resolveKernelWritesConfig, type KernelWrites, type ParticipationKind } from '$lib/server/roster/kernel-writes'
import { displayNameOf } from '$lib/server/roster/mapping'
import { ProjectionError } from '$lib/server/roster/realm-projection'
import { rosterWrite, RosterPortError } from '$lib/server/roster/write-fence'
import { getTenantOrNull } from '$lib/server/tenant/context'
import { normaliseHost } from '$lib/server/tenant/host'
import { ACT_RIGHTS } from './act-rights'
import { audit, customerScopeId } from './audit'
import type { Warning } from './errors'
import { COMMITTEE_ADMIN_ROLE, CUSTOMER_ADMIN_ROLES, granterRoleOf, isAdminRole, projectAfterAdminChange } from './grants'
import { fewAtATime, heldNow, readAccess, roleOf, type InviteAccess, type Write } from './invite-access'
import { InviteRefusal, InviteStepUp, InviteSignInAgain, inviteText } from './invite-errors'
import { inviteLimits, type InviteLimits } from './invite-limits'
import {
  addressOfSubject,
  holdsAnything,
  holdsPrivileged,
  liveGrant,
  liveMembership,
  liveTenure,
  membershipOpen,
  openGrants,
  openTenure,
  personBySubject,
  personsByEmail,
  roleInfo,
  seatInfo,
  today,
  type PersonRef,
  type SeatInfo,
} from './invite-reads'
import {
  claimNewInvite,
  claimResend,
  claimRevoke,
  inviteById,
  INVITE_LIFESPAN_SECONDS,
  listOpenInvites,
  markAccepted,
  markApplied,
  markFailed,
  markRevoked,
  openInviteOf,
  reclaimInvite,
  releaseRevoke,
  savePlaced,
  switchedOffByRevoke,
  type InviteRow,
  type InviteState,
  type Placed,
  type Selections,
  type Standing,
} from './invite-store'
import { NOT_OFFERED_ROLES, ROSTER_ROLES } from './roles'
import { markNamesakes } from '$lib/server/members/person-mark'
import { authorise, isUuid, locateUnit, reachFor, ROLE_KEY, type UnitRef } from './scope'
import { basisSchema } from './voting'

export const MAX_RESENDS = 5
/** The most open invitations one list answers with; a longer list says so. */
const PENDING_LIMIT = 200
/** The app asks for a second factor slightly fresher than the kernel does, so that it does not run out between the check and the writes. */
const STEP_UP_MARGIN_SECONDS = 30

export type InviteActor = RightCheckUser & { loa: number; authTime: number; email?: string }

export type InviteKc = Pick<
  KeycloakAdminClient,
  'findUserByEmail' | 'createInvitedUser' | 'hasCredentials' | 'executeActionsEmail' | 'getUser' | 'updateUser' | 'addRequiredActions' | 'hasOtpCredential'
>

/** Overridable in tests: the account directory of the current tenant. */
export const inviteDeps: { kc(): InviteKc } = { kc: () => getKeycloakAdminClientForCurrentTenant() }

type StepState = 'ok' | 'failed' | 'skipped'
interface InviteSteps {
  account: StepState
  mail: StepState
  placement: StepState
  roles: StepState
}
interface SkippedChoice {
  /** a role key, or `office` */
  key: string
  code: 'role_unavailable' | 'office_unavailable'
}
export interface InviteResult {
  result: 'created' | 'existing_placed' | 'resent' | 'partial'
  inviteId: string | null
  steps: InviteSteps
  /** for `partial`: the code of the step that failed, and its text */
  code?: string
  message?: string
  /** set when this run sent the mail: when its link stops working */
  linkEndsAt?: string
  skipped: SkippedChoice[]
  warnings: Warning[]
}

const SITE = 'gremion-ui/src/lib/server/members-admin/invite.ts#POST:invite:1'

const event = (actor: InviteActor) => ({ locals: { user: actor } })

function freshLogin(actor: InviteActor): boolean {
  const configured = Number(env.STEPUP_FRESHNESS_SECONDS ?? '300')
  const window = Number.isFinite(configured) && configured > 0 ? configured : 300
  return evaluateStepUp({ loa: actor.loa, authTime: actor.authTime }, LOA.STEP_UP, { nowMs: Date.now(), freshnessSeconds: Math.max(window - STEP_UP_MARGIN_SECONDS, 1) }).ok
}

/** The right for this scope, or the refusal: audited once as `member.invite.refused`. */
async function need(actor: InviteActor, right: RightKey, scope: Scope | null, site: string): Promise<void> {
  const denied = await authorise(event(actor), actor, right, scope, site)
  if (denied === null) return
  await audit({ actor: actor.id, field: 'member.invite.refused', scopeId: denied.scopeId, parts: [], result: denied.code })
  throw new InviteRefusal(denied.code, 403)
}

async function refuseSelfInvite(actor: InviteActor, unit: UnitRef | null): Promise<never> {
  await audit({ actor: actor.id, field: 'member.invite.refused', scopeId: unit?.appUnitId ?? (await customerScopeId()), parts: [], result: 'self_grant' })
  throw new InviteRefusal('self_grant', 403)
}

/** What a log line may say about a failure: its class, and the status or fixed code of a directory answer. Never its message. */
function causeOf(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown'
  if (err instanceof KcAdminError) return `${err.name} status ${err.status}`
  if (err instanceof KcInviteError) return `${err.name} ${err.code}`
  return err.name
}

const logDirectory = (operation: string, err: unknown) => console.error(`[invite] a directory call failed (code directory_failed, operation ${operation}, ${causeOf(err)})`)

/** A call to the directory: its failures are one code, and nothing of what it said travels on. */
async function directory<T>(operation: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (err) {
    if (err instanceof KcUserExistsError) throw err
    if (err instanceof KcInviteError && err.code === 'ambiguous_email') throw new InviteRefusal('ambiguous_email', 409)
    logDirectory(operation, err)
    throw new InviteRefusal('directory_failed', 502)
  }
}

/** The second factor as a required action of the account, set up at the next sign-in; an account that has one keeps it (as realm-projection.ts). */
async function requireSecondFactor(subject: string): Promise<void> {
  const kc = inviteDeps.kc()
  if (await directory('hasOtpCredential', () => kc.hasOtpCredential(subject))) return
  await directory('addRequiredActions', () => kc.addRequiredActions(subject, ['CONFIGURE_TOTP']))
}

/** A kernel write as the signed-in person, behind the roster fence. The callback makes the call and reads nothing: the fence holds a connection. */
function fenced<T>(write: (kw: KernelWrites) => Promise<T>): Promise<T> {
  return rosterWrite<T, undefined>(undefined, {
    app: async () => {
      throw new RosterPortError('roster_not_cut_over')
    },
    kernel: (kw) => write(kw),
  })
}

/** Where the mail lands: the customer's own host, never anything a request says. */
function redirectUri(): string {
  const host = normaliseHost(getTenantOrNull()?.primaryHost ?? null)
  if (host === null) throw new InviteRefusal('no_tenant_host', 503)
  return `https://${host}/`
}

// ---- A. the choices, checked before anything ---------------------------------------------------------------------------------

interface Checked {
  sel: Selections
  unit: UnitRef | null
  seat: SeatInfo | null
  /** the roles to grant, the committee admin among them */
  chosenRoles: { key: string; inUnit: boolean }[]
  /** a committee admin or an admin role is among the choices: the person needs a second factor */
  adminChoice: boolean
  needsFresh: boolean
  granterInUnit: string | null
  granterCustomer: string | null
  /** the scope of the audit entries */
  scopeId: string
  /** stored choices that are gone by now (a resend only) */
  skipped: SkippedChoice[]
}

/**
 * The choices of an invitation against the model and the actor's own rights. `holders` are the person ids that may hold the chosen office
 * already. `stored`: the choices are those of an invitation made earlier, which the person asking cannot change: a role or office that is gone by
 * now is left out and named, where a new request is refused.
 */
async function checkChoices(actor: InviteActor, sel: Selections, holders: readonly string[], site: string, stored = false): Promise<Checked> {
  const skipped: SkippedChoice[] = []
  const gone = (refusal: string, choice: SkippedChoice) => {
    if (!stored) throw new InviteRefusal(refusal, 422)
    skipped.push(choice)
  }
  const wantsUnit = sel.standing !== null || sel.seatId !== null || sel.admin
  if (sel.unitId === null && wantsUnit) throw new InviteRefusal('unit_required', 422)
  if (sel.unitId !== null && sel.standing === null) throw new InviteRefusal('standing_required', 422)
  if (sel.standing === 'elected' && sel.basis === null) throw new InviteRefusal('basis_required', 422)

  let unit: UnitRef | null = null
  if (sel.unitId !== null) {
    unit = (await locateUnit(sel.unitId)).row
    if (unit === null || unit.state !== 'active') throw new InviteRefusal('unit_unavailable', 422)
    await need(actor, ACT_RIGHTS.invitePlace, { unit: unit.appUnitId }, site)
  } else {
    // a person who is placed nowhere is made by the kernel's customer-wide right
    await need(actor, ACT_RIGHTS.inviteUnplaced, 'customer', site)
  }

  let seat: SeatInfo | null = null
  if (sel.seatId !== null) {
    seat = await seatInfo(sel.seatId)
    if (seat === null || seat.orgUnitId !== unit!.orgUnitId) throw new InviteRefusal('office_unknown', 422)
    const refusal = !seat.active ? 'office_retired' : seat.single && seat.heldBy.some((p) => !holders.includes(p)) ? 'office_held' : null
    if (refusal !== null) {
      gone(refusal, { key: 'office', code: 'office_unavailable' })
      seat = null
    }
  }

  const keys = [...new Set([...sel.roleKeys, ...(sel.admin ? [COMMITTEE_ADMIN_ROLE] : [])])]
  const chosenRoles: Checked['chosenRoles'] = []
  let privileged = false
  for (const key of keys) {
    if (ROSTER_ROLES.has(key) || NOT_OFFERED_ROLES.has(key) || key.startsWith('ofc_')) throw new InviteRefusal('role_not_grantable', 422)
    const info = await roleInfo(key)
    if (info === null || !info.active) {
      gone('role_unavailable', { key, code: 'role_unavailable' })
      continue
    }
    const inUnit = info.scopeLevel === 'body'
    if (inUnit && unit === null) throw new InviteRefusal('unit_required', 422)
    if (inUnit && info.ownerOrgUnitId !== null && info.ownerOrgUnitId !== unit!.orgUnitId) throw new InviteRefusal('role_owner_scope', 422)
    privileged ||= info.privileged || isAdminRole(key)
    chosenRoles.push({ key, inUnit })
  }
  if (seat?.conferredRoleKey) privileged ||= (await roleInfo(seat.conferredRoleKey))?.privileged === true

  if (chosenRoles.some((r) => r.inUnit)) await need(actor, ACT_RIGHTS.grant, { unit: unit!.appUnitId }, site)
  if (chosenRoles.some((r) => !r.inUnit)) await need(actor, ACT_RIGHTS.grant, 'customer', site)
  let granterInUnit: string | null = null
  let granterCustomer: string | null = null
  if (chosenRoles.length > 0) {
    const facts = await loadFacts(actor)
    granterInUnit = unit === null ? null : granterRoleOf(facts, unit)
    granterCustomer = granterRoleOf(facts, null)
    if (chosenRoles.some((r) => (r.inUnit ? granterInUnit : granterCustomer) === null)) throw new InviteRefusal('no_granter_role', 403)
  }
  const scopeId = unit?.appUnitId ?? (await customerScopeId())
  return { sel, unit, seat, chosenRoles, adminChoice: keys.some(isAdminRole), needsFresh: privileged, granterInUnit, granterCustomer, scopeId, skipped }
}

const requiredActions = (c: Checked): string[] => ['UPDATE_PASSWORD', ...(c.adminChoice ? ['CONFIGURE_TOTP'] : [])]

// ---- C and D. the person, the choices, the realm roles -----------------------------------------------------------------------

interface Target {
  /** the account id the directory answered */
  subject: string
  displayName: string
  email: string
}

interface Run {
  steps: InviteSteps
  /** null = everything that was chosen is in place */
  code: string | null
  /** when the link of the mail this run sent stops working */
  linkEndsAt?: string
  skipped: SkippedChoice[]
  warnings: Warning[]
  /** an external system of the committee is behind; the placement stands (kept apart: it does not leave the invitation unfinished) */
  unprovisioned: Behind | null
}

/** `queued`: the worker repeats the change; `unrecorded`: nothing does so by itself. */
type Behind = 'queued' | 'unrecorded'

const PARTICIPATION: Record<Standing, { kind: ParticipationKind; voting: boolean }> = {
  elected: { kind: 'elected_member', voting: true },
  voting: { kind: 'initiative_member', voting: true },
  non_voting: { kind: 'non_voting_helper', voting: false },
}

const codeOf = (err: unknown): string | null => {
  if (err instanceof KernelWriteError) return err.stepUp ? 'step_up_required' : err.outcomeUnknown ? 'outcome_unknown' : err.code
  if (err instanceof RosterPortError || err instanceof InviteRefusal) return err.code
  if (err instanceof ProjectionError) return 'projection_failed'
  return null
}

// ---- the record of the writes -------------------------------------------------------------------------------------------------

/** The id recorded for a write. A noted write without one is a write whose answer was lost. */
function recordedId(p: Placed, what: Write): string | undefined {
  if (what === 'membership') return p.membershipId
  if (what === 'tenure') return p.tenureId
  return p.grants?.[roleOf(what)]
}

/** Records the id of a write; `undefined` forgets it. */
function record(p: Placed, what: Write, id: string | undefined): void {
  if (what === 'membership') p.membershipId = id
  else if (what === 'tenure') p.tenureId = id
  else {
    const { [roleOf(what)]: _old, ...others } = p.grants ?? {}
    p.grants = id === undefined ? others : { ...others, [roleOf(what)]: id }
  }
}

/** Records what the model holds for every noted write that has no id. True when it found one. */
async function findUnanswered(placed: Placed, sel: Selections, unit: UnitRef | null, personId: string, until: string | null): Promise<boolean> {
  let found = false
  for (const what of (placed.intent ?? []) as Write[]) {
    if (recordedId(placed, what) !== undefined) continue
    const id = await heldNow(what, sel, unit, personId, until)
    if (id === null) continue
    record(placed, what, id)
    found = true
  }
  return found
}

const untouched = (skipped: SkippedChoice[] = []): Run => ({ steps: { account: 'skipped', mail: 'skipped', placement: 'skipped', roles: 'skipped' }, code: null, skipped, warnings: [], unprovisioned: null })

/** A change of the external systems after the roster's: null when every one followed. It never undoes or fails the change. */
async function behind(change: () => Promise<ProvisioningReport>): Promise<Behind | null> {
  try {
    const report = await change()
    if (report.overall === 'ok') return null
    return report.subsystems.some((s) => s.status === 'failed' && !s.willRetry) ? 'unrecorded' : 'queued'
  } catch (err) {
    console.error(`[invite] the services of a committee could not be updated (code provisioning_incomplete, ${causeOf(err)})`)
    return 'unrecorded'
  }
}

const provisioningWarnings = (state: Behind | null): Warning[] =>
  state === null ? [] : [{ code: 'provisioning_incomplete', ...(state === 'unrecorded' ? { detail: 'repeat_not_recorded' } : {}) }]

/**
 * Applies the checked choices. `existed`: this call did not make the account. A failure of a known kind is answered in the run (the row is completed
 * by the caller); any other error is thrown on.
 */
async function applyChoices(actor: InviteActor, c: Checked, target: Target, row: InviteRow | null, existed: boolean): Promise<Run> {
  const run = untouched([...c.skipped])
  const placed: Placed = row === null ? {} : { ...row.placed }
  /** Notes on the row. A row that another run has taken since is not ours to write for: the run stops before its next write. */
  const save = async () => {
    if (row !== null && !(await savePlaced(row, placed))) throw new InviteRefusal('invite_in_progress', 409)
  }
  /**
   * A write, with its intent noted first; the id it made is recorded. The caller found nothing live, so an id recorded earlier is of something
   * ended since. A definite refusal takes the note back: nothing was written. An unknown outcome keeps it. `kernel_unavailable` can also be a
   * connection lost at the commit, so the model is asked before the note goes.
   */
  const noted = async (personId: string, what: Write, write: () => Promise<string>): Promise<string> => {
    record(placed, what, undefined)
    placed.intent = [...new Set([...(placed.intent ?? []), what])]
    await save()
    let id: string
    try {
      id = await write()
    } catch (err) {
      if ((err instanceof KernelWriteError && !err.outcomeUnknown) || err instanceof RosterPortError) {
        // undefined: the model could not be asked, and the note stays
        const held = err instanceof KernelWriteError && err.code === 'kernel_unavailable' ? await heldNow(what, c.sel, c.unit, personId).catch(() => undefined) : null
        if (held === null) placed.intent = placed.intent.filter((x) => x !== what)
        else if (held !== undefined) record(placed, what, held)
        await save()
      }
      throw err
    }
    record(placed, what, id)
    await save()
    return id
  }
  /** Something is live already: if an earlier run noted this write and never got its id, it is this one. */
  const adopt = async (what: Write, existing: string) => {
    if (placed.intent?.includes(what) !== true || recordedId(placed, what) !== undefined) return
    record(placed, what, existing)
    await save()
  }
  const note = (field: string, parts: string[]) => audit({ actor: actor.id, field, scopeId: c.scopeId, parts, result: 'ok' })
  let stage: 'placement' | 'roles' = 'placement'
  try {
    const known = await personBySubject(target.subject)
    if (known !== null && (known.state === 'disabled' || known.state === 'erased')) throw new InviteRefusal('account_disabled', 409)
    let personId = known?.personId ?? null
    if (known === null || known.state === 'invited') {
      const ensured = await fenced((kw) =>
        kw.ensurePerson({ idpSubject: target.subject, displayName: target.displayName, email: target.email, ...(c.unit ? { orgUnitId: c.unit.orgUnitId } : {}) }),
      )
      if (ensured.accountState !== 'active') throw new InviteRefusal('account_disabled', 409)
      personId = ensured.personId
    }
    const person = personId!

    if (c.unit !== null) {
      // checked again at the moment it is applied: the committee and the actor's reach
      const now = (await locateUnit(c.unit.appUnitId)).row
      if (now === null || now.state !== 'active') throw new InviteRefusal('unit_unavailable', 422)
      if (!(await can(actor, ACT_RIGHTS.invitePlace, { unit: c.unit.appUnitId }))) throw new InviteRefusal('forbidden', 403)
      const existing = await liveMembership(person, c.unit.orgUnitId)
      const { kind, voting } = PARTICIPATION[c.sel.standing!]
      if (existing === null) {
        const validFrom = await today()
        const id = await noted(person, 'membership', async () => {
          const written = await fenced((kw) =>
            kw.startMembership(c.unit!.bodyId, { personId: person, orgUnitId: c.unit!.orgUnitId, participationKind: kind, voting, validFrom, ...(c.sel.basis ? { basis: c.sel.basis } : {}) }),
          )
          return written.id
        })
        run.steps.placement = 'ok'
        await note('member.place', [id, person])
      } else {
        await adopt('membership', existing.id)
        if (existing.kind !== kind || existing.voting !== voting) run.warnings.push({ code: 'standing_kept' })
      }
      run.unprovisioned = await behind(() => addPlacedMember(c.unit!.appUnitId, target.subject))
    }

    if (c.seat !== null) {
      const seat = await seatInfo(c.seat.seatId)
      if (seat === null || !seat.active) {
        run.skipped.push({ key: 'office', code: 'office_unavailable' })
      } else {
        const existing = await liveTenure(person, seat.seatId)
        if (existing === null) {
          const startsOn = await today()
          // no succession: an office somebody else holds is never ended by an invitation
          const id = await noted(person, 'tenure', async () => {
            const written = await fenced((kw) =>
              kw.startTenure(seat.seatId, { personId: person, startsOn, plannedEndOn: null, source: 'appointment', succession: false, ...(c.sel.basis ? { basis: c.sel.basis } : {}) }),
            )
            return written.id
          })
          run.steps.placement = 'ok'
          await note('office.assign', [id, person])
        } else {
          await adopt('tenure', existing)
        }
      }
    }

    stage = 'roles'
    // a new account has the requirement from its creation
    if (existed && c.adminChoice) await requireSecondFactor(target.subject)
    for (const role of c.chosenRoles) {
      const info = await roleInfo(role.key)
      const scope: Scope = role.inUnit ? { unit: c.unit!.appUnitId } : 'customer'
      if (info === null || !info.active || !(await can(actor, ACT_RIGHTS.grant, scope))) {
        run.skipped.push({ key: role.key, code: 'role_unavailable' })
        continue
      }
      const resource = role.inUnit ? c.unit!.orgUnitId : null
      const existing = await liveGrant(person, role.key, resource)
      if (existing !== null) {
        await adopt(`grant:${role.key}`, existing)
        continue
      }
      const bodyId = role.inUnit ? c.unit!.bodyId : (await loadFacts(actor)).verwaltungBodyId
      if (bodyId === null) throw new InviteRefusal('unit_unavailable', 422)
      const granterRole = (role.inUnit ? c.granterInUnit : c.granterCustomer)!
      const id = await noted(person, `grant:${role.key}`, async () => {
        const grant = await fenced(() =>
          kernelRightsWrites().issueAuthzGrant({ bodyId, subjectPersonId: person, grantKind: 'role', key: role.key, granterRole, ...(resource ? { resource: { kind: 'org_unit', id: resource } } : {}) }),
        )
        return grant.grantId
      })
      run.steps.roles = 'ok'
      await note(isAdminRole(role.key) ? 'admin.grant' : 'role.grant', [id, person, role.key])
    }

    // every invitee, not only an admin: a placed person needs the `member` realm role the old checks read
    stage = 'placement'
    if ((await projectAfterAdminChange(person)).result !== undefined) {
      run.steps.placement = 'failed'
      run.code = 'projection_failed'
    }
  } catch (err) {
    const code = codeOf(err)
    run.steps[stage] = 'failed'
    run.code = code ?? 'failed'
    if (code === null) {
      if (row !== null) await markFailed(row, 'failed')
      throw err
    }
  }
  return run
}

// ---- E. the mail --------------------------------------------------------------------------------------------------------------

/** Sends the one mail of this intended send. `asked`: a resend, which sends although an earlier mail may have gone. */
async function sendMail(kc: InviteKc, row: InviteRow, actions: string[], uri: string, asked: boolean): Promise<{ state: StepState; code: string | null; linkEndsAt?: string }> {
  const lost = { state: 'skipped', code: 'invite_in_progress' } as const
  const current = await inviteById(row.id)
  if (current === null || current.claim !== row.claim) return lost
  const placed: Placed = { ...current.placed }
  if (placed.mail === 'sent' && !asked) return { state: 'skipped', code: null }
  if (placed.mail === 'sending' && !asked) return { state: 'skipped', code: 'mail_outcome_unknown' }
  placed.mail = 'sending'
  // the sign-in service counts the lifespan from the call: taken before it, this is never later than the real end
  const ends = new Date(Date.now() + INVITE_LIFESPAN_SECONDS * 1000).toISOString()
  const mayEndBefore = placed.linkMayEndAt
  placed.linkMayEndAt = ends
  if (!(await savePlaced(row, placed))) return lost
  try {
    await kc.executeActionsEmail(row.kcUserId, actions, { lifespanSeconds: INVITE_LIFESPAN_SECONDS, clientId: 'gremion-ui', redirectUri: uri })
  } catch (err) {
    // an answer that says no: nothing went. Anything else (a time-out, a lost answer) may have sent it
    const refused = err instanceof KcAdminError || (err instanceof KcInviteError && err.code === 'redirect_uri_invalid')
    if (refused) {
      delete placed.mail
      // this mail did not go; what an earlier one may have sent stays noted
      if (mayEndBefore === undefined) delete placed.linkMayEndAt
      else placed.linkMayEndAt = mayEndBefore
      await savePlaced(row, placed)
    }
    const code = refused ? 'mail_failed' : 'mail_outcome_unknown'
    console.error(`[invite] the mail of an invitation was not confirmed (code ${code}, operation executeActionsEmail, ${causeOf(err)})`)
    return { state: 'failed', code }
  }
  placed.mail = 'sent'
  placed.linkEndsAt = ends
  delete placed.linkMayEndAt
  await savePlaced(row, placed)
  return { state: 'ok', code: null, linkEndsAt: ends }
}

/** Ends a run on an invitation row: mail when everything is in place, the row's state, one audit entry, the answer. */
async function finish(actor: InviteActor, c: Checked, run: Run, row: InviteRow, kc: InviteKc, uri: string, done: 'created' | 'resent'): Promise<InviteResult> {
  if (run.code === null) {
    const mail = await sendMail(kc, row, requiredActions(c), uri, done === 'resent')
    run.steps.mail = mail.state
    run.code = mail.code
    run.linkEndsAt = mail.linkEndsAt
  }
  if (run.code === null) await markApplied(row)
  else await markFailed(row, run.code)
  if (run.code === 'step_up_required') throw new InviteStepUp()
  return answer(actor, c, run, row.id, done)
}

async function answer(actor: InviteActor, c: Checked, run: Run, inviteId: string | null, done: 'created' | 'resent' | 'existing_placed'): Promise<InviteResult> {
  const written = await audit({ actor: actor.id, field: 'member.invite', scopeId: c.scopeId, parts: [inviteId ?? 'none'], result: run.code === null ? done : 'failed' })
  return {
    result: run.code === null ? done : 'partial',
    inviteId,
    steps: run.steps,
    ...(run.code === null ? {} : { code: run.code, message: inviteText(run.code) }),
    ...(run.linkEndsAt === undefined ? {} : { linkEndsAt: run.linkEndsAt }),
    skipped: run.skipped,
    warnings: [...run.warnings, ...provisioningWarnings(run.unprovisioned), ...(written ? [] : [{ code: 'audit_failed' } as const])],
  }
}

// ---- invite -------------------------------------------------------------------------------------------------------------------

const schema = z
  .object({
    firstName: z.string().max(255),
    lastName: z.string().max(255),
    email: z.string().max(320),
    language: z.enum(['de', 'en']),
    unitId: z.string().uuid().optional(),
    standing: z.enum(['elected', 'voting', 'non_voting']).optional(),
    basis: basisSchema.optional(),
    seatId: z.string().uuid().optional(),
    roleKeys: z.array(z.string().regex(ROLE_KEY)).max(20).optional(),
    admin: z.boolean().optional(),
  })
  .strict()


const sameChoices = (s: Selections, row: InviteRow): boolean =>
  s.language === row.language &&
  s.unitId === row.unitId &&
  s.standing === row.standing &&
  s.seatId === row.seatId &&
  s.admin === row.admin &&
  [...s.roleKeys].sort().join(' ') === [...row.roleKeys].sort().join(' ')

/**
 * Would these choices leave behind something an earlier run of this invitation wrote, or may have written? Then they do not replace the stored
 * ones: the row would forget what a revoke has to end.
 */
function leavesBehind(s: Selections, row: InviteRow): boolean {
  const wrote = (id: string | undefined, what: string) => id !== undefined || row.placed.intent?.includes(what) === true
  if (wrote(row.placed.membershipId, 'membership') && (s.unitId !== row.unitId || s.standing !== row.standing)) return true
  if (wrote(row.placed.tenureId, 'tenure') && s.seatId !== row.seatId) return true
  const keys = (x: Selections) => [...x.roleKeys, ...(x.admin ? [COMMITTEE_ADMIN_ROLE] : [])]
  const now = new Set(keys(s))
  return keys(row).some((k) => row.placed.intent?.includes(`grant:${k}`) === true && (!now.has(k) || s.unitId !== row.unitId))
}

/** May the actor act on an invitation of this committee (null: of the customer)? */
const inReach = (actor: InviteActor, unitId: string | null) => can(actor, ACT_RIGHTS.inviteSend, unitId === null ? 'customer' : { unit: unitId })

/**
 * The claim on an unfinished invitation for a direct placement that applies exactly its choices (the mail language places nobody), or null: then
 * that invitation is left as it is.
 */
async function claimSameChoices(actor: InviteActor, sel: Selections, open: InviteRow): Promise<InviteRow | null> {
  const asStored: Selections = { ...sel, language: open.language }
  if (open.state === 'applied' || !sameChoices(asStored, open) || !(await inReach(actor, open.unitId))) return null
  return reclaimInvite(open.id, asStored)
}

export async function inviteMember(actor: InviteActor, raw: Record<string, unknown>, site: string = SITE): Promise<InviteResult> {
  // the right first, for the committee the request names (an id nobody has is refused like a foreign one)
  const scope: Scope | null = raw.unitId === undefined ? 'customer' : (await locateUnit(raw.unitId)).scope
  await need(actor, ACT_RIGHTS.inviteSend, scope, site)

  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw new InviteRefusal('bad_request', 400)
  const i = parsed.data
  const email = normalizeEmail(i.email)
  const firstName = normalizeName(i.firstName)
  const lastName = normalizeName(i.lastName)
  if (!isPlausibleEmail(email)) throw new InviteRefusal('invalid_email', 400)
  if (firstName === '' || lastName === '' || !isAcceptablePersonName(firstName) || !isAcceptablePersonName(lastName)) throw new InviteRefusal('invalid_name', 400)

  const own = [normalizeEmail(actor.email ?? ''), await addressOfSubject(actor.id)]
  if (own.includes(email)) await refuseSelfInvite(actor, scope !== null && scope !== 'customer' ? ((await locateUnit(raw.unitId)).row ?? null) : null)

  const sel: Selections = {
    language: i.language,
    unitId: i.unitId ?? null,
    standing: i.standing ?? null,
    basis: i.basis ?? null,
    seatId: i.seatId ?? null,
    roleKeys: [...new Set(i.roleKeys ?? [])],
    admin: i.admin === true,
  }
  const people = await personsByEmail(email)
  if (people.some((p) => p.state === 'disabled')) throw new InviteRefusal('account_disabled', 409)
  const c = await checkChoices(actor, sel, people.map((p) => p.personId), site)
  if (!freshLogin(actor)) {
    let needed = c.needsFresh
    // binding an account to a person the model already holds gives that account the standing of the person
    for (const p of people.filter((x) => x.subject === null)) needed ||= await holdsPrivileged(p.personId)
    if (needed) throw new InviteStepUp()
  }
  const uri = redirectUri()
  resolveKernelWritesConfig() // a kernel that cannot be called is told before an account is made

  // ---- B. the account
  const kc = inviteDeps.kc()
  let found: KcUser | null = await directory('findUserByEmail', () => kc.findUserByEmail(email))
  if (found === null) {
    // the model holds another account under the address: the kernel would refuse the person after the account exists
    if (people.some((p) => p.subject !== null)) throw new InviteRefusal('email_conflict', 409)
    let created: string | null = null
    try {
      created = await directory('createInvitedUser', () => kc.createInvitedUser({ email, firstName, lastName, locale: sel.language, requiredActions: requiredActions(c) }))
    } catch (err) {
      if (!(err instanceof KcUserExistsError)) throw err
      if (err.code === 'username_taken') throw new InviteRefusal('username_taken', 409)
      // made by another run since the lookup: go on as with an account that is there
      found = await directory('findUserByEmail', () => kc.findUserByEmail(email))
      if (found === null) throw new InviteRefusal('invite_in_progress', 409)
    }
    if (created !== null) {
      const row = await claimNewInvite(created, actor.id, sel)
      if (row === null) throw new InviteRefusal('invite_in_progress', 409)
      const run = await applyChoices(actor, c, { subject: created, displayName: `${firstName} ${lastName}`.slice(0, 200), email }, row, false)
      run.steps.account = 'ok'
      return finish(actor, c, run, row, kc, uri, 'created')
    }
  }

  return inviteExisting(actor, c, found!, email, people, kc, uri)
}

/** The address has an account already. */
async function inviteExisting(actor: InviteActor, c: Checked, found: KcUser, email: string, people: PersonRef[], kc: InviteKc, uri: string): Promise<InviteResult> {
  if (found.id === actor.id) await refuseSelfInvite(actor, c.unit)
  const person = await personBySubject(found.id)
  if (person !== null && (person.state === 'disabled' || person.state === 'erased')) throw new InviteRefusal('account_disabled', 409)
  if (!found.enabled) throw new InviteRefusal((await switchedOffByRevoke(found.id)) ? 'account_disabled_after_revoke' : 'account_disabled', 409)
  if (people.some((p) => p.subject !== null && p.subject !== found.id)) throw new InviteRefusal('email_conflict', 409)
  const hasCredential = await directory('hasCredentials', () => kc.hasCredentials(found.id))
  const open = await openInviteOf(found.id)
  const target: Target = { subject: found.id, displayName: displayNameOf(found), email }

  if (hasCredential) {
    // in use: placed directly, no account, no mail, no row of its own
    const completes = open === null ? null : await claimSameChoices(actor, c.sel, open)
    const run = await applyChoices(actor, c, target, completes, true)
    if (completes !== null) {
      if (run.code === null && run.skipped.length === 0 && run.warnings.length === 0) await markApplied(completes)
      else await markFailed(completes, run.code ?? 'failed')
    }
    if (run.code === 'step_up_required') throw new InviteStepUp()
    return answer(actor, c, run, null, 'existing_placed')
  }

  let row: InviteRow | null
  if (open === null) {
    row = await claimNewInvite(found.id, actor.id, c.sel)
  } else {
    if (!(await inReach(actor, open.unitId))) throw new InviteRefusal('invite_open', 409)
    if (open.placed.revoking !== undefined) throw new InviteRefusal('invite_in_progress', 409)
    if (open.state === 'applied') {
      // the same request again while the invitation is good: nothing to do. Anything else is a resend the admin asks for
      if (sameChoices(c.sel, open) && open.expiresAt.getTime() > Date.now()) {
        const repeat = untouched()
        // nothing is written again; the committee's systems are still asked, so this answer does not read as done while one is behind
        if (c.unit !== null && person !== null && (await liveMembership(person.personId, c.unit.orgUnitId)) !== null) {
          repeat.unprovisioned = await behind(() => addPlacedMember(c.unit!.appUnitId, found.id))
        }
        return answer(actor, c, repeat, open.id, 'existing_placed')
      }
      throw new InviteRefusal('resend_available', 409, open.id)
    }
    if (leavesBehind(c.sel, open)) throw new InviteRefusal('resend_available', 409, open.id)
    row = await reclaimInvite(open.id, c.sel)
  }
  if (row === null) throw new InviteRefusal('invite_in_progress', 409)
  const run = await applyChoices(actor, c, target, row, true)
  return finish(actor, c, run, row, kc, uri, 'created')
}

// ---- resend -------------------------------------------------------------------------------------------------------------------

/** The invitation behind an id, after the actor's right for its committee: an id nobody has is refused like one of another committee. */
async function authorisedInvite(actor: InviteActor, inviteId: string, site: string): Promise<InviteRow> {
  const row = isUuid(inviteId) ? await inviteById(inviteId) : null
  const scope: Scope | null = row === null ? null : row.unitId === null ? 'customer' : (await locateUnit(row.unitId)).scope
  await need(actor, ACT_RIGHTS.inviteSend, scope, site)
  return row!
}

export async function resendInvite(actor: InviteActor, inviteId: string, site: string = SITE): Promise<InviteResult> {
  const row = await authorisedInvite(actor, inviteId, site)
  if (row.state === 'revoked' || row.state === 'expired') throw new InviteRefusal('invite_not_open', 409)
  if (row.state === 'pending' && row.claimFresh) throw new InviteRefusal('invite_in_progress', 409)
  // a revoke that was cut off: only a revoke goes on with it
  if (row.placed.revoking !== undefined) throw new InviteRefusal('invite_not_open', 409)
  if (row.resendCount >= MAX_RESENDS) throw new InviteRefusal('resend_limit', 429)

  const person = await personBySubject(row.kcUserId)
  if (person !== null && (person.state === 'disabled' || person.state === 'erased')) throw new InviteRefusal('account_disabled', 409)
  const c = await checkChoices(actor, row, person === null ? [] : [person.personId], site, true)
  if (c.needsFresh && !freshLogin(actor)) throw new InviteStepUp()
  const uri = redirectUri()
  resolveKernelWritesConfig()

  const kc = inviteDeps.kc()
  let account: KcUser
  try {
    account = await kc.getUser(row.kcUserId)
  } catch (err) {
    if (err instanceof Error && err.message === 'User not found') throw new InviteRefusal('account_gone', 409)
    logDirectory('getUser', err)
    throw new InviteRefusal('directory_failed', 502)
  }
  if (account.id === actor.id) await refuseSelfInvite(actor, c.unit)
  if (!account.enabled) throw new InviteRefusal('account_disabled', 409)
  if (await directory('hasCredentials', () => kc.hasCredentials(row.kcUserId))) throw new InviteRefusal('invite_accepted', 409)
  if (person === null) {
    // not bound yet: the model may hold a person under the address by now, as at the invite
    const people = await personsByEmail(normalizeEmail(account.email))
    if (people.some((p) => p.state === 'disabled')) throw new InviteRefusal('account_disabled', 409)
    if (!freshLogin(actor)) {
      for (const p of people.filter((x) => x.subject === null)) if (await holdsPrivileged(p.personId)) throw new InviteStepUp()
    }
  }

  const claimed = await claimResend(row.id, row.resendCount)
  if (claimed === null) throw new InviteRefusal('invite_in_progress', 409)
  const run = await applyChoices(actor, c, { subject: row.kcUserId, displayName: displayNameOf(account), email: normalizeEmail(account.email) }, claimed, true)
  return finish(actor, c, run, claimed, kc, uri, 'resent')
}

// ---- revoke -------------------------------------------------------------------------------------------------------------------

export interface RevokeResult {
  inviteId: string
  accountDisabled: boolean
  warnings: Warning[]
}

export async function revokeInvite(actor: InviteActor, inviteId: string, site: string = SITE, confirm?: () => Response | null): Promise<RevokeResult> {
  const read = await authorisedInvite(actor, inviteId, site)
  // a revoked row is open to no other run: a repeat works on it as it is. Any other one is taken first
  const repeat = read.state === 'revoked'
  const row = repeat ? read : await claimRevoke(read.id)
  if (row === null) throw new InviteRefusal('invite_in_progress', 409)
  try {
    return await endInvite(actor, row, repeat, site, confirm)
  } catch (err) {
    if (!repeat) await releaseRevoke(row).catch((e: unknown) => console.error(`[invite] a refused revoke could not give its row back (code release_failed, ${causeOf(e)})`))
    throw err
  }
}

/** Ends what the row recorded. The caller holds the row, or it is revoked already (`repeat`). */
async function endInvite(actor: InviteActor, row: InviteRow, repeat: boolean, site: string, confirm?: () => Response | null): Promise<RevokeResult> {
  const placed: Placed = { ...row.placed }
  const save = async () => {
    if (!(await savePlaced(row, placed))) throw new InviteRefusal('invite_in_progress', 409)
  }
  const unit = row.unitId === null ? null : (await locateUnit(row.unitId)).row
  const scopeId = unit?.appUnitId ?? (await customerScopeId())

  const person = await personBySubject(row.kcUserId)
  // a write whose answer was lost is noted and has no id: it is looked up here, and ended with the rest. A repeat counts only what was made before
  // the revoke took the row
  const until = repeat ? (placed.revokedAt ?? null) : null
  const found = person !== null && (!repeat || until !== null) && (await findUnanswered(placed, row, unit, person.personId, until))

  // what is still there of what this invitation placed, and what ending it asks of the actor: all of it before the first write
  const grants = await openGrants(Object.values(placed.grants ?? {}))
  const tenure = placed.tenureId ? await openTenure(placed.tenureId) : null
  const membership = placed.membershipId ? await membershipOpen(placed.membershipId) : false
  if (tenure !== null || membership) await need(actor, ACT_RIGHTS.invitePlace, unit === null ? null : { unit: unit.appUnitId }, site)
  if (grants.some((g) => g.orgUnitId !== null)) await need(actor, ACT_RIGHTS.grant, unit === null ? null : { unit: unit.appUnitId }, site)
  if (grants.some((g) => g.orgUnitId === null)) await need(actor, ACT_RIGHTS.grant, 'customer', site)
  if ((tenure?.privileged || grants.some((g) => g.privileged)) && !freshLogin(actor)) throw new InviteStepUp()
  // the route's own condition (a recent sign-in), after every right and before the first removal
  const again = confirm?.()
  if (again) throw new InviteSignInAgain(again)

  if (found) await save()
  const personId = person?.personId ?? 'none'
  const note = (field: string, parts: string[], result = 'ok') => audit({ actor: actor.id, field, scopeId, parts, result })
  // every removal takes effect at once; a repeat finds what is left
  for (const g of grants) {
    await fenced(() => kernelRightsWrites().revokeAuthzGrant(g.grantId))
    await note(isAdminRole(g.key) ? 'admin.revoke' : 'role.revoke', [g.grantId, personId, g.key])
  }
  if (tenure !== null) {
    await fenced((kw) => kw.endTenure(placed.tenureId!, { now: true, endReason: 'removed' }))
    await note('office.end', [placed.tenureId!, personId])
  }
  let unprovisioned = false
  if (membership) {
    const end = async () => {
      await fenced((kw) => kw.endMembership(placed.membershipId!, { now: true, endReason: 'removed' }))
    }
    try {
      if (unit === null) await end()
      else unprovisioned = (await endPlacedMember(unit.appUnitId, row.kcUserId, end)).overall !== 'ok'
    } catch (err) {
      // asked to sign in again after earlier removals went through: the revoke is done in part, and is told so
      if (err instanceof KernelWriteError && err.code === 'sign_in_again' && (grants.length > 0 || tenure !== null)) throw new KernelWriteError(err.code, err.status, { problem: err.problem, outcomeUnknown: true })
      throw err
    }
    await note('member.unplace', [placed.membershipId!, personId])
  }

  const warnings: Warning[] = unprovisioned ? [{ code: 'provisioning_incomplete' }] : []
  if (!repeat && (await markRevoked(row))) {
    delete placed.revoking
    if (!(await audit({ actor: actor.id, field: 'member.invite', scopeId, parts: [row.id], result: 'revoked' }))) warnings.push({ code: 'audit_failed' })
  }

  if (person !== null) warnings.push(...(await projectAfterRevoke(person.personId, placed, membership || grants.some((g) => CUSTOMER_ADMIN_ROLES.includes(g.key)), save, note)))

  // the account goes only when nobody uses it: no credential, and nothing held. A read that fails leaves it as it is
  let accountDisabled = false
  if (!placed.disabled) {
    try {
      const kc = inviteDeps.kc()
      // another invitation of this account that is open (this one is revoked by now) counts as use
      const inUse =
        (await directory('hasCredentials', () => kc.hasCredentials(row.kcUserId))) || (await openInviteOf(row.kcUserId)) !== null || (person !== null && (await holdsAnything(person.personId)))
      if (!inUse) {
        await directory('updateUser', () => kc.updateUser(row.kcUserId, { enabled: false }))
        accountDisabled = true
      }
    } catch (err) {
      // a failed directory call is logged by directory()
      if (!(err instanceof InviteRefusal && err.code === 'directory_failed')) console.error(`[invite] a revoked invitation could not switch its account off (code account_not_disabled, ${causeOf(err)})`)
      warnings.push({ code: 'projection_failed', detail: 'account_not_disabled' })
    }
  }
  if (accountDisabled) {
    // the account is off: a note that cannot be written only costs the more telling code of a later invite
    placed.disabled = true
    await save().catch((err: unknown) => console.error(`[invite] the switched-off account could not be noted on the invitation (code disable_not_noted, ${causeOf(err)})`))
  }
  return { inviteId: row.id, accountDisabled, warnings }
}

/**
 * The realm roles after a revoke. The row notes that a logout is owed before a role is taken away, and the note goes when the projection ran
 * through: a repeat of the revoke ends the sessions while it stands. The audit entry of a customer admin grant says the same, for the revoke of the
 * grant itself (grants.ts).
 */
async function projectAfterRevoke(
  personId: string,
  placed: Placed,
  removed: boolean,
  save: () => Promise<void>,
  note: (field: string, parts: string[], result?: string) => Promise<boolean>,
): Promise<Warning[]> {
  const owedBefore = placed.logoutOwed === true
  const adminGrants = Object.entries(placed.grants ?? {}).filter(([key]) => CUSTOMER_ADMIN_ROLES.includes(key))
  if (removed && !owedBefore) {
    placed.logoutOwed = true
    await save()
  }
  const projected = await projectAfterAdminChange(personId, { endSessions: owedBefore })
  const failed = projected.result !== undefined
  if (!failed && placed.logoutOwed === true) {
    delete placed.logoutOwed
    await save()
  }
  if (failed || owedBefore) for (const [key, grantId] of adminGrants) await note('admin.revoke', [grantId, personId, key], projected.result ?? 'ok')
  return projected.warnings ?? []
}

// ---- the pending list ---------------------------------------------------------------------------------------------------------

interface PersonName {
  /** the opaque handle of the members API, or null */
  handle: string | null
  name: string | null
}

interface PendingInvite extends PersonName, InviteLimits {
  inviteId: string
  language: 'de' | 'en'
  unitId: string | null
  /** the standing the person has now; the chosen one while there is none */
  standing: Standing | null
  seatId: string | null
  roleKeys: string[]
  admin: boolean
  /** what of the choices the person has */
  access: InviteAccess
  /** the account of the invited person is switched off: no link signs them in */
  accountOff: boolean
  state: InviteState
  invitedAt: string
  /** when the link of the last confirmed mail stops working; null when no mail is known to have gone */
  expiresAt: string | null
  /** set while a mail whose sending was not confirmed may have gone: when its link would stop working */
  mayEndAt: string | null
  /** every link that is known or may be out has stopped working */
  expired: boolean
  resendCount: number
  lastErrorCode: string | null
  invitedBy: PersonName
}

export interface PendingList {
  invites: PendingInvite[]
  /** the directory could not be asked about at least one entry: names are missing and accepted invitations may still be listed */
  directoryUnavailable: boolean
  truncated: boolean
}

const nameOf = (u: KcUser): PersonName => {
  const name = `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim()
  return { handle: u.username && !u.username.includes('@') ? u.username : null, name: name === '' ? null : name }
}

/**
 * When the link of an invitation stops working, from what the mail calls noted. The expiry column of the row is bookkeeping and moves also when no
 * mail goes; it is shown only for a row sent before the end of the link was noted.
 */
function linkTimes(row: InviteRow): { expiresAt: string | null; mayEndAt: string | null; expired: boolean } {
  const sentBefore = row.state === 'applied' && row.placed.mail === 'sent' ? row.expiresAt.toISOString() : null
  const expiresAt = row.placed.linkEndsAt ?? sentBefore
  const mayEndAt = row.placed.linkMayEndAt ?? null
  const ends = [expiresAt, mayEndAt].flatMap((t) => (t === null ? [] : [Date.parse(t)]))
  return { expiresAt, mayEndAt, expired: ends.length > 0 && Math.max(...ends) <= Date.now() }
}

/** The open invitations the actor may manage (every one with a customer-wide reach, else those of their committees). Accepted ones are not pending. */
export async function listPending(actor: InviteActor): Promise<PendingList> {
  const reach = await reachFor(actor, ACT_RIGHTS.inviteSend)
  if (!reach.customerWide && reach.units.length === 0) throw new InviteRefusal('forbidden', 403)
  const found = await listOpenInvites(reach.customerWide ? null : reach.units, PENDING_LIMIT + 1)
  const rows = found.slice(0, PENDING_LIMIT)
  const kc = inviteDeps.kc()
  let directoryUnavailable = false
  // one log line per operation for the whole list, not one per entry
  const failed = new Set<string>()
  const unavailable = (operation: string, err: unknown) => {
    directoryUnavailable = true
    if (!failed.has(operation)) logDirectory(operation, err)
    failed.add(operation)
  }

  const inviters = new Map<string, Promise<PersonName>>()
  /** null = the directory did not name the account */
  const account = async (id: string): Promise<KcUser | null> => {
    try {
      return await kc.getUser(id)
    } catch (err) {
      if (!(err instanceof Error && err.message === 'User not found')) unavailable('getUser', err)
      return null
    }
  }
  const personName = (u: KcUser | null): PersonName => (u === null ? { handle: null, name: null } : nameOf(u))
  const inviter = (id: string) => {
    let hit = inviters.get(id)
    if (!hit) {
      hit = account(id).then(personName)
      inviters.set(id, hit)
    }
    return hit
  }
  const accepted = async (row: InviteRow): Promise<boolean> => {
    if (row.state !== 'applied') return false
    let has: boolean
    try {
      has = await kc.hasCredentials(row.kcUserId)
    } catch (err) {
      unavailable('hasCredentials', err)
      return false
    }
    // noted on the row, so that it takes no place in a later list
    if (has) await markAccepted(row.id).catch((err: unknown) => console.error(`[invite] an accepted invitation could not be noted (code accept_not_noted, ${causeOf(err)})`))
    return has
  }
  type Listed = Omit<PendingInvite, 'access'>
  const one = async (row: InviteRow): Promise<Listed | null> => {
    if (await accepted(row)) return null
    const invitee = await account(row.kcUserId)
    return {
      inviteId: row.id,
      ...personName(invitee),
      accountOff: invitee !== null && !invitee.enabled,
      language: row.language,
      unitId: row.unitId,
      standing: row.standing,
      seatId: row.seatId,
      roleKeys: row.roleKeys,
      admin: row.admin,
      state: row.state,
      invitedAt: row.invitedAt.toISOString(),
      ...linkTimes(row),
      resendCount: row.resendCount,
      lastErrorCode: row.lastErrorCode,
      invitedBy: await inviter(row.invitedBy),
    }
  }
  const listed: { row: InviteRow; entry: Listed }[] = []
  for (let i = 0; i < rows.length; i += 8) {
    const batch = rows.slice(i, i + 8)
    const entries = await Promise.all(batch.map(one))
    entries.forEach((entry, n) => entry !== null && listed.push({ row: batch[n]!, entry }))
  }
  // what the model says of the listed ones, in a pass each: which buttons, then what access
  const listedRows = listed.map((l) => l.row)
  const limits = await fewAtATime(listedRows, await inviteLimits(actor))
  const access = await readAccess(listedRows)
  // namesakes among all the names of this answer, invited and inviting, are told apart; the account ids go no further
  const labels = markNamesakes(
    listed.flatMap(({ row, entry }) => [
      { subject: row.kcUserId, name: entry.name ?? '' },
      { subject: row.invitedBy, name: entry.invitedBy.name ?? '' },
    ]),
  )
  const invites = listed.map(({ row, entry }, n): PendingInvite => ({
    ...entry,
    ...limits[n],
    ...access.get(row.id)!,
    name: labels.get(row.kcUserId) ?? entry.name,
    invitedBy: { ...entry.invitedBy, name: labels.get(row.invitedBy) ?? entry.invitedBy.name },
  }))
  return { invites, directoryUnavailable, truncated: found.length > PENDING_LIMIT }
}
