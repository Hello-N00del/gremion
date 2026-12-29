import type { LayoutServerLoad } from './$types'
import { Role, pageAccessForTenant } from '$lib/auth'
import { makeAuthHelpers } from '$lib/auth/group-helpers'
import { capabilitiesForTenant } from '$lib/auth/capabilities'
import { filterNavForSession, navSchema, retermNav } from '$lib/components/layout/nav-schema'
import { filterNavByRights } from '$lib/rights/nav'
import { getDb } from '$lib/server/db'
import { readConfig, type GremionConfig } from '$lib/server/config'
import { disabledModuleForPath, effectiveModules } from '$lib/server/module-gate'
import { openableAncestors } from '$lib/server/crumb-pages'
import { requireBrand } from '$lib/server/brand'
import { resolveBrand, type Brand } from '$lib/brand'
import { getDataProvider } from '$lib/server/modules/runtime-registry'
import { instanceStateForTenant } from '$lib/server/tenant/instance-state'
import { resolveSourceUrl } from '$lib/source-offer'

type Counts = { approvals: number; liveVotes: number; unread: number }

// Resolve the per-tenant brand server-side. requireBrand fails closed on an
// unresolved tenant — but in the request path tenantResolveHandle has already
// established the TenantContext. The try/catch only degrades a transient config
// read error to the NEUTRAL client fallback (never an institution identity).
function loadBrand(): Brand {
  try {
    return requireBrand()
  } catch (e) {
    // Reaching here means a transient config-read error for an
    // already-resolved tenant. Degrade the cosmetic shell brand to the NEUTRAL
    // fallback — but log it, so a persistently broken tenant config is
    // observable rather than silently neutral-branded.
    console.warn('[brand] requireBrand failed; using neutral fallback brand:', e)
    return resolveBrand()
  }
}

// Sidebar badge counts. Cheap, indexed COUNT(*)s run on every navigation, so
// they degrade to zero on any DB error rather than crashing the whole shell
// (same resilience posture as the /votes load's external lookups). `approvals`
// is the global pending count, gated to users who can approve; per-stage
// eligibility filtering happens on the Freigaben page itself. `liveVotes` counts
// tracked, non-archived committee elections (open/closed state lives in external
// Helios — too expensive to fetch per request).
//
// Session-A inversion A3a: the finance approvals COUNT is now a finance
// data provider on the runtime-registry — the kernel shell no longer imports any
// finance internals. We invoke it ONLY when the session can approve AND finance
// is enabled, so a finance-OFF tenant never even issues the query (the genuine-
// gate). An absent finance module (provider unregistered) degrades to 0. The
// always-on liveVotes COUNT (committee_elections) stays kernel-owned, unchanged.
//
// The running quick polls live in Nextcloud, not in the kernel database, so they come from the votes module's
// data provider and are ADDED to the elections (without them the overview said "0 Abstimmungen laufen" while a
// poll was running). The provider answers from a short cache and caps its own wait; here a rejection or a bad
// number only means "no polls counted", never a broken shell. Skipped while the votes module is off.
async function loadRunningPolls(votesEnabled: boolean): Promise<number> {
  if (!votesEnabled) return 0
  try {
    const n = await (getDataProvider('votes:running-polls-count')?.() ?? 0)
    return Number.isInteger(n) && n > 0 ? n : 0
  } catch (e) {
    console.warn('[shell] running polls count unavailable:', e instanceof Error ? e.message : 'unknown error')
    return 0
  }
}

async function loadCounts(
  canApprove: boolean,
  financeEnabled: boolean,
  votesEnabled: boolean,
): Promise<Pick<Counts, 'approvals' | 'liveVotes'>> {
  const polls = loadRunningPolls(votesEnabled)
  try {
    const sql = getDb()
    const approvals =
      canApprove && financeEnabled
        ? await (getDataProvider('finance:pending-approvals-count')?.() ?? Promise.resolve(0))
        : 0
    const [votesRow] =
      await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM committee_elections WHERE archived_at IS NULL`
    return { approvals, liveVotes: (votesRow?.n ?? 0) + (await polls) }
  } catch {
    return { approvals: 0, liveVotes: await polls }
  }
}

// Matrix unread badge count. Same store the /messages page reads — a single
// short `/sync` against Synapse, summing each room's notification_count (the
// provider may serve a total up to 20 s old from its short per-user cache). The
// Matrix logic itself now lives in the messages module's data provider (Session-A
// inversion A3a), so the kernel shell no longer imports messages
// internals; here we just invoke the registered provider. An absent messages
// module (provider unregistered) degrades to 0 — identical resilience posture to
// the provider's own Matrix/auth-error fallback.
async function loadUnread(accessToken: string | null): Promise<number> {
  const provider = getDataProvider('messages:unread-count')
  if (!provider) return 0
  return provider(accessToken)
}

// The pages above the current one that the top bar's path may lead to ($lib/server/crumb-pages). A fault here only
// means names without links.
async function loadCrumbPages(event: Parameters<LayoutServerLoad>[0], roles: Role[]): Promise<string[]> {
  try {
    return await openableAncestors({
      routeId: event.route?.id,
      pathname: event.url.pathname,
      roles,
      pageAccess: pageAccessForTenant(event.locals.tenant),
      isOff: async (address) => !!(await disabledModuleForPath(address, undefined, event.locals)),
    })
  } catch (e) {
    console.warn('[shell] the pages above this one could not be determined:', e instanceof Error ? e.message : 'unknown error')
    return []
  }
}

export const load: LayoutServerLoad = async (event) => {
  // Register the unread dependency so the messages page can re-run this load
  // (refreshing the Matrix unread total in `counts`) by calling
  // `invalidate('app:unread')` after marking a room read — without a full
  // navigation. The sidebar + top-bar bell both read `counts.unread`.
  event.depends('app:unread')
  // DELIBERATE url read: SvelteKit re-runs a server load on client-side navigation only if it touched `event.url`
  // (uses.url). The disabled-module gate that used to read url.pathname here now lives in hooks.server.ts; dropping
  // this read would stop the root load from refreshing nav, counts, instanceState and session on navigation, and a
  // client-side nav to a module page with no server load of its own (/messages, helios-cb) would send no
  // __data.json, so it would never reach the hook gate and the module's page would render instead of the notice.
  // Guarded by layout.server.test.ts ('reads event.url.pathname'). Do not remove.
  void event.url.pathname
  const session = await event.locals.auth()
  const groups = (session?.user as { groups?: string[] } | undefined)?.groups ?? []
  const roles = (session?.user as { roles?: Role[] } | undefined)?.roles ?? []
  // P2.2-auth A4 (D-CONST): the nav filter routes through the tenant-aware
  // capability accessor. The default tenant (no config.roles override) resolves
  // to the SAME golden CAPABILITIES object, so tenant #1 nav is byte-identical.
  const helpers = makeAuthHelpers({ user: { groups } }, capabilitiesForTenant(event.locals.tenant))
  // Boot-green module read (Pillar-1 P0.2): read enabled modules once so a
  // finance-OFF vertical (no finance schema) never even ISSUES a finance query
  // below. Fail-safe to {} on any config error. (Task 6 reuses `modules` to
  // build the disabled-module nav filter.)
  let modules: Record<string, boolean> = {}
  // False when the config could not be read: the chat service is then not asked at all.
  let configRead = false
  // #289 (HANDOVER-v8 Part F): the per-tenant term-map (display-label overrides).
  // Read alongside modules from the same config; absent for StuRa tenant #1, so
  // termFor falls back to the built-in literals (byte-identical originator).
  let terms: Record<string, string> | undefined
  try {
    const cfg: GremionConfig = readConfig()
    // The modules the request may use: level 2 (the customer's switch) narrowed by level 1 (the platform
    // enablement); a module the platform has not enabled, or whose state could not be read, reads as off,
    // so the navigation, the counts and the chat service follow the same rule as the module gate.
    modules = await effectiveModules(event.locals, cfg.modules)
    terms = cfg.terms
    configRead = true
  } catch {
    modules = {}
    terms = undefined
  }
  const financeEnabled = modules.finance === true
  // Guest is the baseline tier — every visitor (even unauthenticated) sees the
  // guest-gated workspace items, so floor the role set at Guest. hasRole([]) is
  // false for *every* role, which would otherwise hide even Übersicht/Kalender.
  const disabledModules = new Set(Object.entries(modules).filter(([, on]) => on === false).map(([id]) => id))
  // Filter by role/module, THEN re-term the surviving labels per the active
  // tenant's vocabulary (#289). Tenant #1 (no `terms`) → labels unchanged.
  const nav = retermNav(
    // new admin entries (a right, no role) are shown by their right once the roster is in the kernel (U5)
    await filterNavByRights(
      filterNavForSession(navSchema, helpers, [...roles, Role.Guest], disabledModules),
      session?.user as { id: string } | undefined,
    ),
    terms,
  )
  const brand = loadBrand()
  // `terms` is shipped to the client so route screens (Committees, Dashboard,
  // Kalender) and the TopBar breadcrumbs can re-term their own headings via
  // $lib/terms.termFor. `null` (not undefined) so the payload key is explicit.
  const termsPayload = terms ?? null
  // #264 (HANDOVER-v8 Part C): cheap in-memory convergence state for the topbar
  // badge + dashboard banner. The default tenant is migrated at boot → 'ready',
  // so the badge/banner stay hidden in the normal case (instanceReady).
  const instanceState = instanceStateForTenant(event.locals.tenant)
  const emptyCounts: Counts = { approvals: 0, liveVotes: 0, unread: 0 }
  // AGPL-3.0 section 13: the running program offers its Corresponding Source.
  // An operator running a MODIFIED build sets PUBLIC_SOURCE_URL to their own
  // repository — pointing at upstream would make the offer false.
  // Read from process.env, not `$env/dynamic/public`: this value is needed on
  // the SERVER only (it is embedded in the payload below), and the public env
  // module exists to ship variables to the CLIENT. `$env/dynamic/private`
  // cannot supply it either — SvelteKit excludes every name starting with the
  // public prefix from that module, so it would always read undefined and the
  // offer would silently fall back to upstream on a modified build.
  const sourceUrl = resolveSourceUrl(process.env.PUBLIC_SOURCE_URL)
  // #290 (HANDOVER-v8 Part D): expose module enablement to the Dashboard so it
  // strips finance KPIs/CTAs on a finance-OFF tenant (no dead links). The default
  // tenant runs finance ON, so the dashboard is byte-identical for tenant #1.
  // A disabled-module PAGE deep link never reaches this load: hooks.server.ts answers it with 403 and the
  // in-shell "Modul nicht aktiv" page (module-off-response.ts) before any route resolves. It must NOT be
  // thrown from here: an error() from the ROOT layout load renders SvelteKit's static error template, not
  // +error.svelte inside +layout.svelte (no shell, raw "module-disabled:<id>" text).
  // Without a session the path leads nowhere but to the start page.
  if (!session) return { session: null, nav, counts: emptyCounts, brand, terms: termsPayload, instanceState, financeEnabled, sourceUrl, crumbPages: [] }
  const crumbPages = await loadCrumbPages(event, [...roles, Role.Guest])
  const { user, expires } = session as { user: typeof session.user; expires: string }
  // Fetch DB-backed badge counts and the Matrix unread total in parallel — the
  // Matrix /sync is independent of the Postgres COUNT(*)s.
  const accessToken = (event.locals as { accessToken?: string | null }).accessToken ?? null
  const [dbCounts, unread] = await Promise.all([
    // An absent key means on here (the module gate itself treats an absent key as off); only an explicit false switches the poll count off.
    loadCounts(helpers.canApproveAny(), financeEnabled, modules.votes !== false),
    // The chat service is only asked while the messages module is not switched off (an absent key counts as on, like
    // the polls count above) and the module configuration could be read.
    configRead && modules.messages !== false ? loadUnread(accessToken) : Promise.resolve(0),
  ])
  const counts: Counts = { ...dbCounts, unread }
  return { session: { user, expires }, nav, counts, brand, terms: termsPayload, instanceState, financeEnabled, sourceUrl, crumbPages }
}
