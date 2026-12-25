// WI-4B Unified Mitglieder — friendly, leak-free Member projection.
//
// A Member *is* a Keycloak user (real UUID, server-side only) plus optional
// `org_unit_members` rows. This module assembles the friendly client DTO from
// the Keycloak admin client + the governance DB, emitting only the design's
// friendly German strings — never a raw UUID, group id, realm-role key, or any
// "Keycloak"/"SSO" plumbing string. The client-facing `id` is the opaque
// username handle; action endpoints resolve it back to the UUID server-side
// (see ./resolve-handle). An e-mail address is told only to the person themself
// and to whoever administers them (./address).
//
// Friendly strings mirror the v6 design contract (`contracts.jsx §2`
// FRIENDLY_ROLES / FRIENDLY_SCOPES), which differ from the `$lib/auth/labels.ts`
// strings for the admin tiers (e.g. it-admin → "IT-Team" here vs
// "IT-Administration" there). The Vorstand and council-admin chips now read the
// labels.ts names: `vorstand` → "Vorstand", `council-admin` → "Gremienverwaltung"
// (Karenz phase 1; council-admin used to be shown as "Vorstand"). The labels.ts
// util stays the source of truth for hidden-plumbing rules elsewhere.
import { roleLabel } from '$lib/auth/labels'
import { getKeycloakAdminClientForCurrentTenant, type KcUser, type KeycloakAdminClient } from '$lib/server/keycloak-admin'
import { infixSearch } from './search-words'
import { markNamesakes, personMark } from './person-mark'
import { statusLock, type StatusActor, type StatusLock } from './status-rule'
import { administersMembersOf, isAddress, nameWithoutAddress } from './address'
import { foldedIncludes } from '$lib/server/search/fold'
import { getOrgUnitIdsForUser, getOrgUnitIdsForUsers, getOrgUnit, listOrgUnitMembers, listOrgUnits } from '$lib/server/governance/org-units-db'
import { tlog } from '$lib/server/observability/tenant-log'
import { m } from '$lib/i18n/paraglide/messages.js'
import { canSeeOrgUnit, seesAllGovernance, type Viewer } from '$lib/server/governance/visibility'

export interface MemberMembership {
  gremium_or_referat_name: string
  ou_key: string
  role: string // Gewählt | Berufen | Angestellt | Mitglied
  term: string | null
}

export interface Member {
  id: string // opaque handle (username), never the UUID; in the basic view a mark where the user name is an address the reader is not told
  name: string
  email: string | null // null where the reader is not told it
  enabled: boolean
  roles: string[] // friendly
  scopes: string[] // friendly capabilities
  memberships: MemberMembership[]
  placed: boolean
  /** there only in the admin list: why the reader may not switch this account on or off */
  locked?: StatusLock
}

// design strings (contracts.jsx §2 FRIENDLY_SCOPES) — raw group id → capability
const SCOPE_FROM_GROUP: Record<string, () => string> = {
  'ref-finanzen-hv': () => m['member.scopeApproveReceipts'](),
  'ref-finanzen-kv': () => m['member.scopeCheckReceipts'](),
  'ref-finanzen': () => m['member.scopeEditFinance'](),
  admin: () => m['member.scopeManageMembers'](),
  'it-admin': () => m['member.scopeSystem'](),
}
const SCOPE_ORDER = ['ref-finanzen-hv', 'ref-finanzen-kv', 'ref-finanzen', 'admin', 'it-admin']
const MEMBERSHIP_ROLE: Record<string, () => string> = {
  elected: () => m['member.typeElected'](),
  unelected: () => m['member.typeAppointed'](),
  employee: () => m['member.typeEmployee'](),
}

function formatTerm(start: string | Date | null, end: string | Date | null): string | null {
  if (!start && !end) return null
  const y = (d: string | Date | null) => (d ? new Date(d).getFullYear() : '…')
  return `${y(start)} – ${y(end)}`
}

export async function memberView(u: KcUser, actor?: StatusActor): Promise<Member> {
  const kc = getKeycloakAdminClientForCurrentTenant()
  // Degrade-not-error: memberView runs inside listMembers' Promise.all over up to
  // 500 users, so one user's KC role/group fetch failure must NOT reject the whole
  // members page — we log the degradation (visible in the fleet log) and fall back
  // to [] so the member still renders, just without that facet.
  const [realmRoles, groups, ouIds] = await Promise.all([
    kc
      .listUserRoles(u.id)
      .then((r) => r.map((x) => x.name))
      .catch((err) => {
        tlog('warn', '[member-view] KC role/group fetch degraded', { userId: u.id, error: String(err) })
        return [] as string[]
      }),
    kc
      .listUserGroups(u.id)
      .then((g) => g.map((x) => x.name))
      .catch((err) => {
        tlog('warn', '[member-view] KC role/group fetch degraded', { userId: u.id, error: String(err) })
        return [] as string[]
      }),
    getOrgUnitIdsForUser(u.id),
  ])

  const memberships: MemberMembership[] = []
  for (const ouId of ouIds) {
    const ou = await getOrgUnit(ouId)
    if (!ou) continue
    const row = (await listOrgUnitMembers(ouId)).find((m) => m.user_keycloak_id === u.id)
    memberships.push({
      gremium_or_referat_name: ou.name,
      ou_key: ou.id,
      role: row ? (MEMBERSHIP_ROLE[row.membership_type]?.() ?? row.membership_type) : m['auth.roleLabel.member'](),
      term: row ? formatTerm(row.term_start, row.term_end) : null,
    })
  }

  const placed = memberships.length > 0
  const roles: string[] = []
  if (placed) roles.push(m['auth.roleLabel.member']())
  // Karenz phase 1: "Vorstand" is its own realm role now, not the council-admin chip. council-admin shows the
  // $lib/auth/labels.ts name (Gremienverwaltung).
  if (realmRoles.includes('vorstand')) roles.push(roleLabel('vorstand'))
  if (realmRoles.includes('council-admin')) roles.push(roleLabel('council-admin'))
  if (groups.includes('admin')) roles.push(m['member.roleAdmin']())
  if (realmRoles.includes('it-admin')) roles.push(m['member.roleItTeam']())
  if (groups.includes('ref-finanzen')) roles.push(m['error.role.finance']())
  if (!placed && realmRoles.includes('guest')) roles.push(m['member.roleInvited']())

  const scopes = SCOPE_ORDER.filter((g) => groups.includes(g)).map((g) => SCOPE_FROM_GROUP[g]!())
  // roles that could not be read lock nothing: the route still judges
  const locked = actor ? statusLock(actor, { id: u.id, handle: u.username, roles: realmRoles }) : undefined

  return {
    id: u.username,
    name: [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.username,
    email: u.email,
    enabled: u.enabled,
    roles: [...new Set(roles)],
    scopes,
    memberships,
    placed,
    ...(locked ? { locked } : {}),
  }
}

// R29-F104-KTWIN (kernel twin of F1-FIX-04 / S3#33, operator decision D-3): the
// basic directory drops the memberships of units the viewer may not see (a
// committee_only unit the viewer is not in), so the directory does not reveal a
// roster the committee pages and the members API hide. A person whose every
// membership is hidden from this viewer is dropped too: listing them with no
// visible unit would tell the viewer that they sit in a hidden one. A failed
// lookup of the viewer's own units fails CLOSED (committee_only memberships
// hidden) and is logged. `placed` and the friendly roles are computed before
// the redaction.
async function redactHiddenMemberships(viewer: Viewer | null, members: Member[]): Promise<Member[]> {
  if (seesAllGovernance(viewer)) return members
  const keys = [...new Set(members.flatMap((m) => m.memberships.map((x) => x.ou_key)))]
  const units = new Map(await Promise.all(keys.map(async (k) => [k, await getOrgUnit(k)] as const)))
  const own = new Set(
    viewer
      ? await getOrgUnitIdsForUser(viewer.id).catch((err) => {
          tlog('warn', 'members: viewer unit lookup failed, hiding committee_only memberships', { error: String(err) })
          return [] as readonly string[]
        })
      : [],
  )
  return members
    .map((m) => ({
      ...m,
      memberships: m.memberships.filter((x) => {
        const unit = units.get(x.ou_key)
        return !!unit && canSeeOrgUnit(viewer, unit, own.has(x.ou_key))
      }),
    }))
    .filter((m) => m.memberships.length > 0)
}

export interface PersonHit {
  /** The opaque username handle, as in Member.id: never the Keycloak UUID. Null in the basic view for an
   *  account whose user name is an e-mail address: the handle would be that address. */
  handle: string | null
  name: string
  /** Set for the admin view only. */
  email: string | null
  /** The visible units of the person (non-admin view); empty for the admin view. */
  units: string[]
}

/** Namesakes among the hits are told apart (person-mark.ts); the account ids go no further than this. */
function markHits(found: readonly { subject: string; hit: PersonHit }[]): PersonHit[] {
  const labels = markNamesakes(found.map((f) => ({ subject: f.subject, name: f.hit.name })))
  return found.map((f) => ({ ...f.hit, name: labels.get(f.subject) ?? f.hit.name }))
}

/**
 * The committees of each of these accounts that the viewer may see, by name: what the directory shows them (redactHiddenMemberships). A failed
 * lookup of the viewer's own committees fails CLOSED (committee_only ones hidden) and is logged.
 */
export async function visibleUnitNames(viewer: Viewer, userIds: readonly string[]): Promise<Map<string, string[]>> {
  const memberships = await getOrgUnitIdsForUsers(userIds)
  const units = new Map((await listOrgUnits()).map((unit) => [unit.id, unit]))
  const own = new Set(
    await getOrgUnitIdsForUser(viewer.id).catch((err) => {
      tlog('warn', 'committee names: viewer unit lookup failed, hiding committee_only units', { error: err instanceof Error ? err.name : 'error' })
      return [] as readonly string[]
    }),
  )
  return new Map(
    userIds.map((userId) => [
      userId,
      (memberships.get(userId) ?? []).flatMap((id) => {
        const unit = units.get(id)
        return unit && canSeeOrgUnit(viewer, unit, own.has(id)) ? [unit.name] : []
      }),
    ]),
  )
}

/** How many accounts one request to Keycloak asks for. */
const PEOPLE_PAGE = 50

/** How many matching accounts the basic view reads in all, the same bound as listMembers. */
const PEOPLE_SCAN_MAX = 500

/**
 * People search for the command palette, the same audience as listMembers.
 *
 * Admin view: enabled or not, placed or not, found by name, user name or e-mail address (Keycloak's own
 * match); the e-mail address is returned. Basic view: only enabled, placed people with at least one unit
 * the viewer may see (the rule redactHiddenMemberships applies to the directory), found by their DISPLAYED
 * NAME alone. Keycloak also matches the e-mail address and the user name, so the hits are narrowed to the
 * name here: matching on an address would let a typed address confirm that somebody holds it. No address
 * is returned: a part of a name that is one is no part of the displayed name (nameWithoutAddress), and an
 * account whose user name is an e-mail address is shown by its first and last name only (no handle; without
 * a name it is left out), so the address cannot come out through a label or a link.
 * Because the narrowing happens after Keycloak answered, one page can consist of accounts matched through
 * the shared mail domain alone: the basic view therefore reads page after page until `limit` people
 * qualify, the realm has no more matches, or PEOPLE_SCAN_MAX accounts have been read.
 * `words` are searchWords() output, already free of Keycloak's wildcard and quote characters.
 */
export async function searchMembers(
  kc: KeycloakAdminClient,
  opts: {
    words: readonly string[]
    adminView: boolean
    viewer: Viewer | null
    limit: number
    /** Called once when the viewer's own units could not be read and the search went on without them. */
    onViewerLookupFailed?: () => void
  },
): Promise<PersonHit[]> {
  if (opts.words.length === 0 || opts.limit < 1) return []
  const search = infixSearch(opts.words)
  const isAccount = (u: KcUser) => !u.username.startsWith('service-account-')

  if (opts.adminView) {
    const found = await kc.listUsers({ search, max: PEOPLE_PAGE, first: 0 })
    return markHits(
      found
        .filter(isAccount)
        .slice(0, opts.limit)
        .map((u) => {
          const fullName = [u.firstName, u.lastName].filter(Boolean).join(' ').trim()
          return { subject: u.id, hit: { handle: u.username, name: fullName || u.username, email: u.email || null, units: [] } }
        }),
    )
  }

  // The viewer's own units, read once and only when a candidate with a unit is there to compare them with.
  let own: ReadonlySet<string> | null = null
  const ownUnits = async (): Promise<ReadonlySet<string>> => {
    own ??= new Set(
      opts.viewer
        ? await getOrgUnitIdsForUser(opts.viewer.id).catch((err) => {
            opts.onViewerLookupFailed?.()
            tlog('warn', 'people search: viewer unit lookup failed, hiding committee_only units', { error: err instanceof Error ? err.name : 'error' })
            return [] as readonly string[]
          })
        : [],
    )
    return own
  }
  // The units are read once for the whole search, and only when a candidate has a membership; the
  // memberships of a page of candidates are one query.
  let unitsById: ReadonlyMap<string, Awaited<ReturnType<typeof listOrgUnits>>[number]> | null = null
  const hits: { subject: string; hit: PersonHit }[] = []
  for (let first = 0; first < PEOPLE_SCAN_MAX && hits.length < opts.limit; first += PEOPLE_PAGE) {
    const page = await kc.listUsers({ search, max: PEOPLE_PAGE, first, enabled: true })
    const named = page
      .filter(isAccount)
      .map((u) => ({ u, name: nameWithoutAddress(u) }))
      .filter(({ name }) => name !== '' && opts.words.every((w) => foldedIncludes(name, w)))
    const memberships = named.length > 0 ? await getOrgUnitIdsForUsers(named.map(({ u }) => u.id)) : new Map<string, readonly string[]>()
    if ([...memberships.values()].some((ids) => ids.length > 0)) {
      unitsById ??= new Map((await listOrgUnits()).map((unit) => [unit.id, unit]))
    }
    const mine = unitsById ? await ownUnits() : new Set<string>()
    for (const { u, name } of named) {
      if (hits.length >= opts.limit) break
      const units: string[] = []
      for (const id of memberships.get(u.id) ?? []) {
        const unit = unitsById?.get(id)
        if (unit && canSeeOrgUnit(opts.viewer, unit, mine.has(id))) units.push(unit.name)
      }
      if (units.length > 0) hits.push({ subject: u.id, hit: { handle: isAddress(u.username) ? null : u.username, name, email: null, units } })
    }
    if (page.length < PEOPLE_PAGE) break
  }
  return markHits(hits)
}

/** The handles of the people whose address a reader of the basic view is told: their own, and those of the committees they administer. */
async function addressReadable(viewer: Viewer | null, members: readonly Member[], subjects: ReadonlyMap<string, string>): Promise<ReadonlySet<string>> {
  if (!viewer) return new Set()
  const units = [...new Set(members.flatMap((m) => m.memberships.map((x) => x.ou_key)))]
  const administered = new Set((await Promise.all(units.map(async (unit) => ((await administersMembersOf(viewer, unit)) ? [unit] : [])))).flat())
  return new Set(members.filter((m) => subjects.get(m.id) === viewer.id || m.memberships.some((x) => administered.has(x.ou_key))).map((m) => m.id))
}

/** `actor`: who may switch accounts in the admin view, for the lock of each row. */
export async function listMembers(opts: { adminView: boolean; viewer: Viewer | null; actor?: StatusActor }): Promise<Member[]> {
  const kc = getKeycloakAdminClientForCurrentTenant()
  // admin sees all incl. disabled/invited; basic view starts from enabled only
  const users = await kc.listUsers({ first: 0, max: 500, enabled: opts.adminView ? undefined : true })
  const members = await Promise.all(users.map((u) => memberView(u, opts.adminView ? opts.actor : undefined)))
  // the account id behind each handle: it goes into a namesake's mark and never into the answer
  const subjects = new Map(users.map((u, i) => [members[i]!.id, u.id]))
  const marked = (shown: readonly Member[]): Member[] => {
    // after the redaction: a mark must not tell of a namesake the viewer is not shown
    const labels = markNamesakes(shown.map((m) => ({ subject: subjects.get(m.id)!, name: m.name })))
    return shown.map((m) => ({ ...m, name: labels.get(subjects.get(m.id)!) ?? m.name }))
  }
  if (opts.adminView) return marked(members)

  const placed = members.filter((m) => m.placed && m.enabled)
  // asked before the redaction: administering a committee does not depend on what the directory shows of it
  const readable = await addressReadable(opts.viewer, placed, subjects)
  const accounts = new Map(users.map((u) => [u.username, u]))
  const shown = (await redactHiddenMemberships(opts.viewer, placed)).flatMap((m) => {
    if (readable.has(m.id)) return [m]
    const name = nameWithoutAddress(accounts.get(m.id)!)
    // nothing to show but the address: left out, as in the people search
    return name === '' ? [] : [{ ...m, name, email: null }]
  })
  // a handle that is an address is replaced last: everything above finds the row by it
  return marked(shown).map((m) => (readable.has(m.id) || !isAddress(m.id) ? m : { ...m, id: personMark(subjects.get(m.id)!, 8) }))
}
