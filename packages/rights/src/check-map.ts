// The check map: every place the product decides by a role name or a group name today, with the right that
// replaces it and a frozen copy of the old gate. The equivalence test compares the old and the new answer
// for every entry; the coverage test (a file-level scan of the source tree) keeps the map complete.
//
// SITE IDS. `<repo path>#<kind>:<function>:<n>`
//   kind      the discriminator: GET|POST|PUT|PATCH|DELETE (an exported request handler), load (a page load),
//             layout (a layout load), action (a named form action; `default` for the default one),
//             fn (any other function: helpers, closures, objects), script (a name bound in a .svelte script).
//   function  the enclosing function, handler or bound name, read from the code.
//   n         the 1-based ordinal of the gate in that function, in source order, so several gates in one
//             function get distinct ids.
// Declarations are not comparisons, so no scan finds them; they have their own ids:
//   `<manifest path>#page:<segment>`   a page declared with minRole in a module manifest
//   `<path>#nav:<href>`                 a navigation item declared with a role
// The path is the module source (modules/<id>/app/...), never the generated copy under gremion-ui/src.
//
// SCOPE. `unit` = decided about one committee (the equivalence test evaluates it at the person's own committee,
// because the old ladder never looked at the committee); `customer` = decided about the whole customer.

import type { RightKey } from './catalogue.ts'
import { any, group, guestOnly, literal, not, role, type LegacyGate } from './legacy.ts'

export interface CheckSite {
  site: string
  module: string
  right: RightKey
  scope: 'unit' | 'customer'
  legacy: LegacyGate
  /** Where the old gate is richer than its role reading, or the mapping is a judgement call. */
  note?: string
}

const GUEST = role('guest')
const MEMBER = role('member')
const FINANCE = role('finance')
const COUNCIL = role('council-admin')
const IT = role('it-admin')
const COUNCIL_OR_IT = any(COUNCIL, IT)
// the dashboard names these groups as the finance staff (routes/+page.svelte)
const FIN_GROUPS = group('ref-finanzen', 'ref-finanzen-kv', 'ref-finanzen-hv', 'admin', 'it-admin')
// the finance helpers ask the composed capability map for the groups of a finance capability id; the ids are
// contributed by the finance manifest, which is not part of this tree, so no module declares them and the helper
// answers false for everybody (group-helpers.ts: an absent capability grants nothing). F3 re-derives these from the
// finance manifest when that module is flipped.
const NO_FINANCE_MANIFEST = group()
const NO_FINANCE_NOTE = 'the finance capability ids come from the finance manifest, absent from this tree: nobody passes'

type Scope = CheckSite['scope']
type Gate = (id: string, module: string, right: RightKey, scope: Scope, legacy: LegacyGate, note?: string) => CheckSite

/** A builder for the gates of one file. */
const file = (path: string): Gate => (id, module, right, scope, legacy, note) => ({
  site: `${path}#${id}`, module, right, scope, legacy, ...(note ? { note } : {}),
})

const page = (path: string, segment: string, module: string, right: RightKey, minRole: LegacyGate, scope: Scope = 'customer'): CheckSite =>
  ({ site: `${path}#page:${segment}`, module, right, scope, legacy: minRole })
const nav = (path: string, href: string, module: string, right: RightKey, minRole: LegacyGate, scope: Scope = 'customer'): CheckSite =>
  ({ site: `${path}#nav:${href}`, module, right, scope, legacy: minRole })

const UI = 'gremion-ui/src/'
const mod = (m: string): string => `modules/${m}/app/`

// ---------------------------------------------------------------------------------------------------------
// Pages and navigation items declared in manifests and in the built-in nav schema
// ---------------------------------------------------------------------------------------------------------
const CORE_MANIFEST = `${UI}lib/modules/manifests/core.ts`
const GOV_MANIFEST = `${UI}lib/modules/manifests/governance.ts`
const NAV_SCHEMA = `${UI}lib/components/layout/nav-schema.ts`

const DECLARATIONS: CheckSite[] = [
  page(CORE_MANIFEST, 'dashboard', 'kernel', 'idt.public.read', GUEST),
  page(CORE_MANIFEST, 'module-off', 'kernel', 'idt.public.read', GUEST),
  page(CORE_MANIFEST, 'settings', 'kernel', 'idt.profile.edit', MEMBER),
  page(CORE_MANIFEST, 'systemstatus', 'kernel', 'idt.system.read', IT),
  page(GOV_MANIFEST, 'members', 'kernel', 'idt.members.view', MEMBER),
  page(GOV_MANIFEST, 'committees', 'kernel', 'idt.public.read', GUEST),
  page(GOV_MANIFEST, 'portal', 'kernel', 'idt.portal.manage', COUNCIL),
  page(GOV_MANIFEST, 'protokolle', 'kernel', 'idt.public.read', GUEST),
  page(GOV_MANIFEST, 'beschluesse', 'kernel', 'idt.public.read', GUEST),
  page(`${mod('board')}lib/modules/manifests/board.ts`, 'tasks', 'board', 'brd.board.use', MEMBER),
  page(`${mod('calendar')}lib/modules/manifests/calendar.ts`, 'calendar', 'calendar', 'cal.event.view', GUEST),
  page(`${mod('content')}lib/modules/manifests/content.ts`, 'content', 'content', 'content.view', MEMBER),
  page(`${mod('content')}lib/modules/manifests/content.ts`, 'news', 'content', 'content.news.manage', COUNCIL),
  page(`${mod('elections')}lib/modules/manifests/elections.ts`, 'elections', 'elections', 'elections.view', MEMBER),
  page(`${mod('files')}lib/modules/manifests/files.ts`, 'files', 'files', 'files.use', MEMBER),
  page(`${mod('handover')}lib/modules/manifests/handover.ts`, 'handover', 'handover', 'handover.use', MEMBER),
  page(`${mod('messaging')}lib/modules/manifests/messages.ts`, 'messages', 'messaging', 'messages.use', MEMBER),
  page(`${mod('publishing')}lib/modules/manifests/newsletter.ts`, 'newsletter', 'publishing', 'newsletter.manage', FINANCE, 'unit'),
  page(`${mod('vault')}lib/modules/manifests/vault.ts`, 'vault', 'vault', 'vault.use', MEMBER),
  page(`${mod('votes')}lib/modules/manifests/votes.ts`, 'polls', 'votes', 'gov.poll.use', MEMBER),
  page(`${mod('votes')}lib/modules/manifests/votes.ts`, 'votes', 'votes', 'gov.votes.view', MEMBER),

  nav(NAV_SCHEMA, '/', 'kernel', 'idt.public.read', GUEST),
  nav(NAV_SCHEMA, '/calendar', 'calendar', 'cal.event.view', GUEST),
  nav(NAV_SCHEMA, '/tasks', 'board', 'brd.board.use', MEMBER),
  nav(NAV_SCHEMA, '/files', 'files', 'files.use', MEMBER),
  nav(NAV_SCHEMA, '/messages', 'messaging', 'messages.use', MEMBER),
  nav(NAV_SCHEMA, '/committees', 'kernel', 'idt.public.read', GUEST),
  nav(NAV_SCHEMA, '/protokolle', 'kernel', 'idt.public.read', GUEST),
  nav(NAV_SCHEMA, '/beschluesse', 'kernel', 'idt.public.read', GUEST),
  nav(NAV_SCHEMA, '/portal', 'kernel', 'idt.portal.manage', COUNCIL),
  nav(NAV_SCHEMA, '/content', 'content', 'content.news.manage', COUNCIL),
  nav(NAV_SCHEMA, '/members', 'kernel', 'idt.members.view', MEMBER),
  nav(NAV_SCHEMA, '/settings', 'kernel', 'idt.settings.manage', IT),
  nav(NAV_SCHEMA, '/systemstatus', 'kernel', 'idt.system.read', IT),
  nav(`${mod('handover')}lib/modules/manifests/handover.ts`, '/handover', 'handover', 'handover.use', MEMBER),
  nav(`${mod('messaging')}lib/modules/manifests/messages.ts`, '/messages/manage', 'messaging', 'messages.rooms.manage', COUNCIL, 'unit'),
  nav(`${mod('publishing')}lib/modules/manifests/newsletter.ts`, '/newsletter', 'publishing', 'newsletter.manage', FINANCE, 'unit'),
  nav(`${mod('vault')}lib/modules/manifests/vault.ts`, '/vault', 'vault', 'vault.use', MEMBER),
  nav(`${mod('votes')}lib/modules/manifests/votes.ts`, '/votes', 'votes', 'gov.votes.view', MEMBER),
]

// ---------------------------------------------------------------------------------------------------------
// Kernel: libraries
// ---------------------------------------------------------------------------------------------------------
const kernelLib: CheckSite[] = [
  file(`${UI}lib/server/access-records.ts`)('fn:mayReadAccessRecords:1', 'kernel', 'idt.access_records.read', 'customer', COUNCIL),
  file(`${UI}lib/server/erasure/route-guards.ts`)('fn:adminOrNull:1', 'kernel', 'idt.erasure.manage', 'customer', IT),
  file(`${UI}lib/server/governance/visibility.ts`)('fn:seesAllGovernance:1', 'kernel', 'idt.structure.manage', 'customer', COUNCIL,
    'a council admin sees every committee regardless of its visibility'),
  file(`${UI}lib/server/governance/visibility.ts`)('fn:canSeeOrgUnit:1', 'kernel', 'idt.members.view', 'unit', MEMBER,
    'members see the committees visible to all members'),
  file(`${UI}lib/server/module-karenz/retained/serve.ts`)('fn:canReadRetained:1', 'kernel', 'idt.retained.read', 'customer', any(FINANCE, role('vorstand'), role('auditor'))),
  file(`${UI}lib/server/module-switch/service.ts`)('fn:mayManageModules:1', 'kernel', 'idt.module.switch', 'customer', COUNCIL),
  file(`${UI}lib/server/tenant/provisioner/council-verify.ts`)('fn:councilAdminStanding:1', 'kernel', 'idt.module.switch', 'customer', literal('council-admin', 'it-admin'),
    'the executor re-reads the requesting person in the customer realm: a literal council-admin or it-admin realm role (the composite roles of the realm), no ladder'),
  file(`${UI}lib/server/profile/account-actions.ts`)('fn:startAccountAction:1', 'kernel', 'idt.profile.edit', 'customer', MEMBER),
  file(`${UI}lib/server/profile/own-name.ts`)('fn:saveOwnName:1', 'kernel', 'idt.profile.edit', 'customer', MEMBER),
  file(`${UI}lib/server/search/palette-search.ts`)('fn:searchForPalette:1', 'kernel', 'idt.search.admin', 'customer', COUNCIL_OR_IT),
  // the finance helpers decide by the groups the finance manifest lists; no manifest is modelled here, so nobody passes
  // (see NO_FINANCE_MANIFEST above), F3 completes it from the manifest
  file(`${UI}lib/auth/group-helpers.ts`)('fn:canApproveAny:1', 'finance', 'fin.expense.approve', 'customer', NO_FINANCE_MANIFEST, NO_FINANCE_NOTE),
  file(`${UI}lib/auth/group-helpers.ts`)('fn:canEditBudget:1', 'finance', 'fin.budget.edit', 'customer', NO_FINANCE_MANIFEST, NO_FINANCE_NOTE),
  file(`${UI}lib/auth/group-helpers.ts`)('fn:canApproveBudget:1', 'finance', 'fin.budget.approve', 'customer', NO_FINANCE_MANIFEST, NO_FINANCE_NOTE),
  file(`${UI}lib/auth/group-helpers.ts`)('fn:canConfigureFints:1', 'finance', 'fin.config.manage', 'customer', NO_FINANCE_MANIFEST, NO_FINANCE_NOTE),
  file(`${UI}lib/auth/group-helpers.ts`)('fn:canManageSubOrgs:1', 'finance', 'fin.config.manage', 'customer', NO_FINANCE_MANIFEST, NO_FINANCE_NOTE),
]

// ---------------------------------------------------------------------------------------------------------
// Kernel: root and members pages
// ---------------------------------------------------------------------------------------------------------
const rootLayout = file(`${UI}routes/+layout.server.ts`)
const rootPage = file(`${UI}routes/+page.server.ts`)
const rootSvelte = file(`${UI}routes/+page.svelte`)
const kernelPages: CheckSite[] = [
  rootLayout('layout:load:1', 'kernel', 'idt.public.read', 'customer', GUEST, 'floors the role list at guest for the navigation'),
  rootLayout('layout:load:2', 'kernel', 'idt.public.read', 'customer', GUEST, 'floors the role list at guest for the links of the top bar path, as for the navigation'),
  rootLayout('layout:load:3', 'finance', 'fin.expense.approve', 'customer', NO_FINANCE_MANIFEST, 'approval counter in the shell (canApproveAny); ' + NO_FINANCE_NOTE),
  rootPage('load:load:1', 'kernel', 'idt.members.view', 'customer', MEMBER, 'the unplaced branch of the dashboard'),
  rootPage('load:load:2', 'finance', 'fin.expense.approve', 'customer', NO_FINANCE_MANIFEST, 'canApproveAny; ' + NO_FINANCE_NOTE),
  rootPage('load:load:3', 'finance', 'fin.ledger.read', 'customer', group('admin'), 'the admin group sees every approval; the finance rights are not yet part of a vendor bundle, so this site is not yet aligned'),
  rootSvelte('script:canApprove:1', 'finance', 'fin.expense.approve', 'customer', NO_FINANCE_MANIFEST, 'canApproveAny; ' + NO_FINANCE_NOTE),
  rootSvelte('script:isStaff:1', 'finance', 'fin.expense.approve', 'customer', FIN_GROUPS, 'hasAny over the literal group list: picks the staff dashboard'),

  file(`${UI}routes/beschluesse/+page.server.ts`)('load:load:1', 'kernel', 'idt.beschluesse.manage', 'unit', COUNCIL),
  file(`${UI}routes/committees/+page.server.ts`)('load:load:1', 'kernel', 'idt.structure.manage', 'unit', literal('council-admin', 'it-admin')),
  file(`${UI}routes/committees/+page.server.ts`)('load:load:2', 'kernel', 'idt.structure.manage', 'customer', COUNCIL, 'may create a committee'),
  file(`${UI}routes/portal/+page.server.ts`)('load:load:1', 'kernel', 'idt.portal.manage', 'customer', COUNCIL),
  file(`${UI}routes/protokolle/+page.server.ts`)('load:load:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),

  file(`${UI}routes/members/+layout.server.ts`)('layout:load:1', 'kernel', 'idt.members.view', 'customer', MEMBER),
  file(`${UI}routes/members/+layout.server.ts`)('layout:load:2', 'kernel', 'idt.membership.manage', 'customer', COUNCIL_OR_IT),
  file(`${UI}routes/members/+page.server.ts`)('load:load:1', 'kernel', 'idt.membership.manage', 'customer', COUNCIL_OR_IT),
  file(`${UI}routes/members/committees/new/+page.server.ts`)('load:load:1', 'kernel', 'idt.structure.manage', 'customer', COUNCIL),
  file(`${UI}routes/members/committees/new/+page.server.ts`)('action:default:1', 'kernel', 'idt.structure.manage', 'customer', COUNCIL),
  file(`${UI}routes/members/committees/[id]/+layout.server.ts`)('layout:load:1', 'kernel', 'idt.members.view', 'unit', MEMBER),
  file(`${UI}routes/members/committees/[id]/+page.server.ts`)('load:load:1', 'kernel', 'idt.membership.manage', 'unit', COUNCIL),
  file(`${UI}routes/members/committees/[id]/folder/+server.ts`)('POST:POST:1', 'kernel', 'idt.structure.manage', 'unit', COUNCIL),
  file(`${UI}routes/members/committees/[id]/protokolle/+page.svelte`)('script:isAdmin:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  file(`${UI}routes/members/committees/[id]/protokolle/new/+page.server.ts`)('load:load:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  file(`${UI}routes/members/committees/[id]/protokolle/[protocolId]/+page.server.ts`)('load:load:1', 'kernel', 'idt.protocol.publish', 'unit', COUNCIL,
    'two-person publish; the later realm role lists are display lists, not gates'),
  file(`${UI}routes/members/committees/[id]/protokolle/[protocolId]/+page.svelte`)('script:isAdmin:1', 'kernel', 'idt.protocol.publish', 'unit', COUNCIL),

  file(`${UI}routes/settings/+layout.server.ts`)('layout:load:1', 'kernel', 'idt.profile.edit', 'customer', MEMBER),
  file(`${UI}routes/settings/+layout.server.ts`)('layout:load:2', 'kernel', 'idt.settings.manage', 'customer', IT),
  file(`${UI}routes/settings/+layout.server.ts`)('layout:load:3', 'kernel', 'idt.module.switch', 'customer', COUNCIL),
  // pages that read the layout's role flag through parent(): the flag is the layout's gate, so the page is a gate of its own
  file(`${UI}routes/settings/zugriffsprotokoll/+page.server.ts`)('load:load:1', 'kernel', 'idt.access_records.read', 'customer', COUNCIL,
    'council administration only: the layout isAdmin flag read through parent()'),
  file(`${UI}routes/settings/compliance/print/+page.server.ts`)('load:load:1', 'kernel', 'idt.settings.manage', 'customer', IT,
    'the layout isITAdmin flag read through parent()'),
  file(`${UI}routes/settings/compliance/verzeichnis-print/+page.server.ts`)('load:load:1', 'kernel', 'idt.settings.manage', 'customer', IT,
    'the layout isITAdmin flag read through parent()'),
]

// ---------------------------------------------------------------------------------------------------------
// Kernel: API handlers (hooks skip /api, so each handler decides for itself)
// ---------------------------------------------------------------------------------------------------------
const gov = (p: string): Gate => file(`${UI}routes/api/governance/committees/${p}`)
const protocols = (p: string): Gate => file(`${UI}routes/api/protocols/${p}`)
const settings = (p: string): Gate => file(`${UI}routes/api/settings/${p}`)
const groups = (p: string): Gate => file(`${UI}routes/api/groups/${p}`)

const kernelApi: CheckSite[] = [
  file(`${UI}routes/api/committees/[id]/beschluesse/settings/+server.ts`)('PATCH:PATCH:1', 'kernel', 'idt.beschluesse.manage', 'unit', COUNCIL),
  file(`${UI}routes/api/committees/[id]/child-term/+server.ts`)('PATCH:PATCH:1', 'kernel', 'idt.structure.manage', 'unit', literal('council-admin', 'it-admin')),

  gov('+server.ts')('GET:GET:1', 'kernel', 'idt.public.read', 'customer', GUEST),
  gov('+server.ts')('POST:POST:1', 'kernel', 'idt.structure.manage', 'customer', COUNCIL),
  gov('[id]/+server.ts')('GET:GET:1', 'kernel', 'idt.members.view', 'unit', MEMBER),
  gov('[id]/+server.ts')('PATCH:PATCH:1', 'kernel', 'idt.structure.manage', 'unit', COUNCIL),
  gov('[id]/+server.ts')('DELETE:DELETE:1', 'kernel', 'idt.structure.manage', 'unit', COUNCIL),
  gov('[id]/history/+server.ts')('GET:GET:1', 'kernel', 'idt.members.view', 'unit', MEMBER),
  gov('[id]/history/+server.ts')('GET:GET:2', 'kernel', 'idt.audit.read', 'unit', COUNCIL, 'admins see the full history'),
  gov('[id]/members/+server.ts')('GET:GET:1', 'kernel', 'idt.members.view', 'unit', MEMBER),
  gov('[id]/members/+server.ts')('POST:POST:1', 'kernel', 'idt.membership.manage', 'unit', COUNCIL),
  gov('[id]/members/[userId]/+server.ts')('DELETE:DELETE:1', 'kernel', 'idt.membership.manage', 'unit', COUNCIL),
  gov('[id]/provision/+server.ts')('POST:POST:1', 'kernel', 'idt.structure.manage', 'unit', COUNCIL),
  gov('[id]/roles/+server.ts')('GET:GET:1', 'kernel', 'idt.members.view', 'unit', MEMBER),
  gov('[id]/roles/+server.ts')('POST:POST:1', 'kernel', 'idt.role.manage', 'unit', COUNCIL),
  gov('[id]/roles/[roleId]/assign/+server.ts')('POST:POST:1', 'kernel', 'idt.membership.manage', 'unit', COUNCIL),
  gov('[id]/roles/[roleId]/revoke/+server.ts')('POST:POST:1', 'kernel', 'idt.membership.manage', 'unit', COUNCIL),

  // user management (U5): the shadow log read and the rights mode write; the old gate is the it-admin of the other settings routes
  settings('rights-shadow/+server.ts')('GET:GET:1', 'kernel', 'idt.settings.manage', 'customer', IT),
  settings('rights-mode/+server.ts')('POST:POST:1', 'kernel', 'idt.settings.manage', 'customer', IT,
    'the only route where the old role gate outlives a flip: a switch back to shadow is decided by the old it-admin role alone (with the step-up), so a customer whose rights cannot be read can always go back; a switch to decide goes through the shared check and needs roster.source kernel and, for the kernel module, the settings right of the caller'),
  // user management (U7): the roster cutover (the status read and the five actions); the it-admin is the bootstrap gate, before the backfill nobody holds a grant
  settings('roster-cutover/+server.ts')('GET:GET:1', 'kernel', 'idt.settings.manage', 'customer', IT),
  settings('roster-cutover/+server.ts')('POST:POST:1', 'kernel', 'idt.settings.manage', 'customer', IT),

  groups('+server.ts')('GET:GET:1', 'kernel', 'idt.groups.manage', 'customer', COUNCIL),
  groups('+server.ts')('POST:POST:1', 'kernel', 'idt.groups.manage', 'customer', COUNCIL),
  groups('[id]/+server.ts')('GET:GET:1', 'kernel', 'idt.groups.manage', 'customer', COUNCIL),
  groups('[id]/+server.ts')('PATCH:PATCH:1', 'kernel', 'idt.groups.manage', 'customer', COUNCIL),
  groups('[id]/+server.ts')('DELETE:DELETE:1', 'kernel', 'idt.settings.manage', 'customer', IT, 'deleting a group was an it-admin act; no catalogue right is held by the it-admin alone for it, idt.settings.manage is the nearest'),

  file(`${UI}routes/api/members/[handle]/status/+server.ts`)('PATCH:PATCH:1', 'kernel', 'idt.person.manage', 'customer', COUNCIL,
    'the rank loop further down only lets a caller disable a person whose ranked roles the caller also holds; with rights.mode.kernel decide the target rule of lib/rights/standing.ts replaces it'),
  file(`${UI}routes/api/users/+server.ts`)('GET:GET:1', 'kernel', 'idt.person.manage', 'customer', COUNCIL),

  file(`${UI}lib/server/members/address.ts`)('fn:administersMembersOf:1', 'kernel', 'idt.membership.manage', 'unit', COUNCIL,
    'who is told the e-mail address of a person of a committee: the council and IT admins, and on the kernel roster the administrator of that committee'),

  protocols('+server.ts')('POST:POST:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  protocols('[id]/+server.ts')('PATCH:PATCH:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  protocols('[id]/+server.ts')('DELETE:DELETE:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL, 'admins may delete any draft'),
  protocols('[id]/action-items/+server.ts')('fn:requireAdmin:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  protocols('[id]/action-items/[itemId]/+server.ts')('fn:requireAdmin:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  protocols('[id]/internal-part/+server.ts')('fn:requireAdmin:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  file(`${UI}lib/server/protocols/public-preview-access.ts`)('fn:requirePreviewableProtocol:1', 'kernel', 'idt.protocol.publish', 'unit', COUNCIL,
    'the preview before publishing: an admin, or a person the two-person rule lets approve (a voting member of the body)'),
  protocols('[id]/publish/+server.ts')('POST:POST:1', 'kernel', 'idt.protocol.publish', 'unit', COUNCIL),
  protocols('[id]/resolutions/+server.ts')('fn:requireAdmin:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  protocols('[id]/resolutions/[resId]/+server.ts')('fn:requireAdmin:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  protocols('[id]/submit/+server.ts')('POST:POST:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  protocols('[id]/withdraw/+server.ts')('POST:POST:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),
  protocols('[id]/wopi-token/+server.ts')('GET:GET:1', 'files', 'files.use', 'customer', not(guestOnly),
    'guest-only detection: no role other than guest'),
  protocols('[id]/wopi-token/+server.ts')('GET:GET:2', 'kernel', 'idt.members.view', 'customer', MEMBER,
    'a member, or anyone when the protocol allows guest editing (a per-record flag, not a role)'),
  protocols('resolutions/[resId]/challenges/+server.ts')('fn:requireMember:1', 'kernel', 'idt.protocol.challenge', 'unit', MEMBER),
  protocols('resolutions/[resId]/challenges/[challengeId]/+server.ts')('fn:requireAdmin:1', 'kernel', 'idt.protocol.write', 'unit', COUNCIL),

  settings('+server.ts')('GET:GET:1', 'kernel', 'idt.settings.manage', 'customer', IT),
  settings('+server.ts')('PATCH:PATCH:1', 'kernel', 'idt.settings.manage', 'customer', IT),
  settings('backup/+server.ts')('fn:requireITAdmin:1', 'kernel', 'idt.settings.manage', 'customer', IT),
  settings('erasure/[id]/+server.ts')('GET:GET:1', 'kernel', 'idt.erasure.manage', 'customer', IT),
  settings('loeschkonzept/+server.ts')('GET:GET:1', 'kernel', 'idt.settings.manage', 'customer', IT),
  settings('loeschkonzept/+server.ts')('PATCH:PATCH:1', 'kernel', 'idt.settings.manage', 'customer', IT),
  settings('reset/+server.ts')('POST:POST:1', 'kernel', 'idt.settings.manage', 'customer', IT),
  settings('verarbeitungsverzeichnis/+server.ts')('fn:isAdmin:1', 'kernel', 'idt.settings.manage', 'customer', IT),
  settings('wipe/+server.ts')('POST:POST:1', 'kernel', 'idt.settings.manage', 'customer', IT),
  file(`${UI}routes/api/setup/test-smtp/+server.ts`)('POST:POST:1', 'kernel', 'idt.settings.manage', 'customer', IT),
]

// ---------------------------------------------------------------------------------------------------------
// Modules (module-owned code lives under modules/<id>/app)
// ---------------------------------------------------------------------------------------------------------
const board = (p: string): Gate => file(`${mod('board')}${p}`)
const boardSites: CheckSite[] = [
  board('lib/server/board/scope.ts')('fn:resolveBoardOrgUnitScope:1', 'board', 'brd.scope.all', 'customer', literal('it-admin'), 'the it-admin sees every committee board'),
  board('routes/api/board/+server.ts')('GET:GET:1', 'board', 'brd.board.use', 'customer', MEMBER),
  board('routes/api/board/+server.ts')('POST:POST:1', 'board', 'brd.board.use', 'customer', MEMBER),
  board('routes/api/board/[id]/+server.ts')('GET:GET:1', 'board', 'brd.board.use', 'customer', MEMBER),
  board('routes/api/board/[id]/cards/+server.ts')('fn:gate:1', 'board', 'brd.board.use', 'customer', MEMBER),
  board('routes/api/board/[id]/promotable/+server.ts')('GET:GET:1', 'board', 'brd.board.use', 'customer', MEMBER),
  board('routes/api/board/[id]/promote/+server.ts')('POST:POST:1', 'board', 'brd.board.use', 'customer', MEMBER),
  board('routes/tasks/+page.server.ts')('load:load:1', 'board', 'brd.board.use', 'customer', MEMBER),
]

const cal = (p: string): Gate => file(`${mod('calendar')}${p}`)
const calApi = 'routes/api/calendar/'
const calendarSites: CheckSite[] = [
  cal('lib/server/calendar/event-authz.ts')('fn:loadEventAuthzContext:1', 'calendar', 'cal.event.manage', 'unit', COUNCIL, 'a council admin may edit any event'),
  cal(`${calApi}automations/helios/+server.ts`)('POST:POST:1', 'calendar', 'cal.settings.manage', 'unit', COUNCIL),
  cal(`${calApi}automations/holidays/sync/+server.ts`)('POST:POST:1', 'calendar', 'cal.settings.shared', 'customer', IT),
  cal(`${calApi}automations/minutes/+server.ts`)('POST:POST:1', 'calendar', 'cal.automation.minutes', 'customer', MEMBER),
  cal(`${calApi}automations/minutes/confirm/+server.ts`)('POST:POST:1', 'calendar', 'cal.settings.manage', 'unit', COUNCIL),
  cal(`${calApi}automations/minutes/protocol/[id]/+server.ts`)('fn:requireOffer:1', 'calendar', 'cal.event.manage', 'unit', COUNCIL, 'voting members of the body take over dates from its minutes too'),
  cal(`${calApi}event-types/+server.ts`)('GET:GET:1', 'calendar', 'cal.event.view', 'customer', GUEST),
  cal(`${calApi}event-types/+server.ts`)('POST:POST:1', 'calendar', 'cal.settings.manage', 'unit', COUNCIL),
  cal(`${calApi}event-types/[id]/+server.ts`)('DELETE:DELETE:1', 'calendar', 'cal.settings.manage', 'unit', COUNCIL),
  cal(`${calApi}events/+server.ts`)('GET:GET:1', 'calendar', 'cal.event.view', 'customer', GUEST),
  cal(`${calApi}events/+server.ts`)('POST:POST:1', 'calendar', 'cal.event.create', 'customer', MEMBER),
  cal(`${calApi}events/[id]/+server.ts`)('GET:GET:1', 'calendar', 'cal.event.view', 'customer', GUEST),
  cal(`${calApi}events/[id]/+server.ts`)('PATCH:PATCH:1', 'calendar', 'cal.event.create', 'customer', MEMBER),
  cal(`${calApi}events/[id]/+server.ts`)('DELETE:DELETE:1', 'calendar', 'cal.event.create', 'customer', MEMBER),
  cal(`${calApi}settings/committees/[id]/+server.ts`)('GET:GET:1', 'calendar', 'cal.event.view', 'customer', GUEST),
  cal(`${calApi}settings/committees/[id]/+server.ts`)('PATCH:PATCH:1', 'calendar', 'cal.settings.manage', 'unit', COUNCIL),
  cal(`${calApi}settings/shared/+server.ts`)('GET:GET:1', 'calendar', 'cal.event.view', 'customer', GUEST),
  cal(`${calApi}settings/shared/+server.ts`)('PATCH:PATCH:1', 'calendar', 'cal.settings.shared', 'customer', IT),
  cal('routes/calendar/+page.svelte')('script:readonly:1', 'calendar', 'cal.event.create', 'customer', not(guestOnly), 'read-only mode for a guest-only session'),
]

const content = (p: string): Gate => file(`${mod('content')}${p}`)
const contentSites: CheckSite[] = [
  content('lib/server/content/route-auth.ts')('fn:requireContentRead:1', 'content', 'content.view', 'customer', MEMBER),
  content('lib/server/content/route-auth.ts')('fn:requireContentAuthor:1', 'content', 'content.author', 'unit', any(COUNCIL, group('admin', 'it-admin')),
    'a council admin, or a member of a group the content manifest lists'),
  content('lib/server/content/route-auth.ts')('fn:requireContentPublish:1', 'content', 'content.publish', 'unit', any(COUNCIL, group('admin', 'it-admin')),
    'a council admin, or a member of a group the content manifest lists'),
  content('lib/server/content/route-auth.ts')('fn:requireContentPublishInstagram:1', 'content', 'content.publish.instagram', 'unit', group(),
    'group-only; the manifest lists no group, so nobody passes by default'),
  content('routes/api/news/+server.ts')('POST:POST:1', 'content', 'content.news.manage', 'customer', COUNCIL),
  content('routes/api/news/[id]/+server.ts')('PATCH:PATCH:1', 'content', 'content.news.manage', 'customer', COUNCIL),
  content('routes/api/news/[id]/+server.ts')('DELETE:DELETE:1', 'content', 'content.news.manage', 'customer', COUNCIL),
  content('routes/news/+page.server.ts')('load:load:1', 'content', 'content.news.manage', 'customer', COUNCIL),
  content('routes/news/[id]/edit/+page.server.ts')('load:load:1', 'content', 'content.news.manage', 'customer', COUNCIL),
  content('routes/news/[id]/edit/+page.server.ts')('action:save:1', 'content', 'content.news.manage', 'customer', COUNCIL),
  content('routes/news/[id]/edit/+page.server.ts')('action:publish:1', 'content', 'content.news.manage', 'customer', COUNCIL),
  content('routes/news/[id]/edit/+page.server.ts')('action:unpublish:1', 'content', 'content.news.manage', 'customer', COUNCIL),
]

const elections = (p: string): Gate => file(`${mod('elections')}${p}`)
const electionSites: CheckSite[] = [
  elections('routes/api/elections/+server.ts')('GET:GET:1', 'elections', 'elections.view', 'customer', MEMBER),
  elections('routes/api/elections/+server.ts')('GET:GET:2', 'elections', 'elections.manage', 'unit', COUNCIL),
  elections('routes/api/elections/+server.ts')('POST:POST:1', 'elections', 'elections.view', 'customer', MEMBER),
  elections('routes/api/elections/+server.ts')('POST:POST:2', 'elections', 'elections.create', 'unit', COUNCIL),
  elections('routes/elections/+page.server.ts')('load:load:1', 'elections', 'elections.view', 'customer', MEMBER),
  elections('routes/elections/+page.server.ts')('load:load:2', 'elections', 'elections.manage', 'unit', COUNCIL_OR_IT),
  elections('routes/elections/+page.server.ts')('load:load:3', 'elections', 'elections.create', 'unit', COUNCIL_OR_IT,
    'the button for a new election, asked as held in any committee like the empty creation form'),
  elections('routes/elections/manage/+page.server.ts')('load:load:1', 'elections', 'elections.manage', 'unit', COUNCIL_OR_IT),
  elections('routes/elections/new/+page.server.ts')('load:load:1', 'elections', 'elections.view', 'customer', MEMBER),
  elections('routes/elections/new/+page.server.ts')('load:load:2', 'elections', 'elections.create', 'unit', COUNCIL_OR_IT),
  elections('routes/elections/[id]/+page.server.ts')('load:load:1', 'elections', 'elections.view', 'customer', MEMBER),
  elections('routes/elections/[id]/+page.server.ts')('load:load:2', 'elections', 'elections.manage', 'unit', COUNCIL_OR_IT),
  elections('routes/elections/[id]/manage/+page.server.ts')('load:load:1', 'elections', 'elections.manage', 'unit', COUNCIL_OR_IT),
  elections('routes/elections/[id]/manage/+page.server.ts')('action:freeze:1', 'elections', 'elections.manage', 'unit', COUNCIL_OR_IT),
]

const files = (p: string): Gate => file(`${mod('files')}${p}`)
const fileSites: CheckSite[] = [
  files('lib/server/files/retained-sink.ts')('fn:RETAINED_READER_ROLES:1', 'files', 'files.retained.read', 'customer',
    literal('council-admin', 'vorstand', 'finance', 'auditor', 'it-admin'), 'a literal role list, no ladder'),
  files('routes/api/files/upload-chunk/+server.ts')('fn:requireWrite:1', 'files', 'files.use', 'customer', not(guestOnly), 'guest-only detection'),
  files('routes/api/files/[...path]/+server.ts')('fn:isGuestOnly:1', 'files', 'files.use', 'customer', not(guestOnly), 'guest-only detection'),
  files('routes/files/[...path]/+page.server.ts')('fn:requireFolderThere:1', 'files', 'files.use', 'customer', not(guestOnly), 'guest-only detection'),
  files('routes/files/+page.server.ts')('load:load:1', 'files', 'files.groups.manage', 'customer', COUNCIL,
    'shows how full the file storage is; a display for those who administer the files, no write'),
  files('routes/files/+page.svelte')('script:readonly:1', 'files', 'files.use', 'customer', not(guestOnly), 'guest-only detection'),
  files('routes/files/[...path]/+page.svelte')('script:readonly:1', 'files', 'files.use', 'customer', not(guestOnly), 'guest-only detection'),
  files('routes/files/groups/[group]/+page.svelte')('script:hasAccess:1', 'files', 'files.groups.manage', 'customer', COUNCIL_OR_IT,
    'a member of the group passes as well (per-folder, not a role)'),
]

const handover = (p: string): Gate => file(`${mod('handover')}${p}`)
const handoverSites: CheckSite[] = [
  handover('lib/server/handover/access.ts')('fn:createHandoverAccess:1', 'handover', 'handover.admin', 'customer', literal('it-admin')),
  handover('lib/server/handover/screen-actions.ts')('fn:sessionOf:1', 'handover', 'handover.use', 'customer', MEMBER),
  handover('lib/server/handover/track-screens.ts')('fn:screenLoad:1', 'handover', 'handover.use', 'customer', MEMBER),
  handover('lib/server/handover/tracks-route.ts')('fn:guarded:1', 'handover', 'handover.use', 'customer', MEMBER),
]

const msg = (p: string): Gate => file(`${mod('messaging')}${p}`)
const rooms = 'routes/api/messages/rooms/'
const messagingSites: CheckSite[] = [
  msg('lib/server/messages/auto-join.ts')('fn:autoJoinOwnUnitRooms:1', 'messaging', 'messages.use', 'customer', MEMBER),
  msg('lib/server/messages/poll-actions/target.ts')('fn:meetingTarget:1', 'messaging', 'cal.event.create', 'customer', MEMBER, 'who may set a chat poll to enter its date into the calendar, as by hand'),
  msg(`${rooms}+server.ts`)('POST:POST:1', 'messaging', 'messages.rooms.manage', 'unit', COUNCIL),
  msg(`${rooms}[roomId]/+server.ts`)('PATCH:PATCH:1', 'messaging', 'messages.rooms.manage', 'unit', COUNCIL),
  msg(`${rooms}[roomId]/+server.ts`)('DELETE:DELETE:1', 'messaging', 'messages.rooms.delete', 'customer', IT),
  msg(`${rooms}[roomId]/messages/[eventId]/+server.ts`)('DELETE:DELETE:1', 'messaging', 'messages.rooms.manage', 'unit', COUNCIL),
  msg(`${rooms}[roomId]/archive/+server.ts`)('POST:POST:1', 'messaging', 'messages.rooms.manage', 'unit', COUNCIL),
  msg(`${rooms}[roomId]/unarchive/+server.ts`)('POST:POST:1', 'messaging', 'messages.rooms.manage', 'unit', COUNCIL),
  msg(`${rooms}[roomId]/unit/+server.ts`)('GET:GET:1', 'messaging', 'messages.rooms.manage', 'unit', COUNCIL),
  msg('routes/api/video/meeting-room/+server.ts')('POST:POST:1', 'messaging', 'messages.use', 'customer', MEMBER),
  msg('routes/api/video/token/+server.ts')('POST:POST:1', 'messaging', 'messages.use', 'customer', MEMBER, 'decides the guest or member branch of the call token'),
  msg('routes/messages/+page.svelte')('script:canStartCall:1', 'messaging', 'messages.use', 'customer', MEMBER),
  msg('routes/messages/+page.svelte')('script:isRoomAdmin:1', 'messaging', 'messages.rooms.manage', 'unit', COUNCIL),
  msg('routes/messages/+page.svelte')('script:isITAdmin:1', 'messaging', 'messages.rooms.delete', 'customer', IT),
  msg('routes/messages/manage/+page.server.ts')('load:load:1', 'messaging', 'messages.rooms.manage', 'unit', COUNCIL),
  msg('routes/messages/manage/+page.svelte')('script:isITAdmin:1', 'messaging', 'messages.rooms.delete', 'customer', IT),
]

const pub = (p: string): Gate => file(`${mod('publishing')}${p}`)
const nl = 'routes/api/newsletter/'
const nlPages = 'routes/newsletter/'
const publishingSites: CheckSite[] = [
  pub(`${nl}+server.ts`)('GET:GET:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nl}+server.ts`)('POST:POST:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nl}lists/+server.ts`)('GET:GET:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nl}lists/+server.ts`)('POST:POST:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nl}lists/[id]/+server.ts`)('DELETE:DELETE:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nl}lists/[id]/members/+server.ts`)('POST:POST:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nl}lists/[id]/members/+server.ts`)('GET:GET:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nl}lists/[id]/members/[memberId]/+server.ts`)('DELETE:DELETE:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nl}[id]/+server.ts`)('fn:requireFinance:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nl}[id]/preview/+server.ts`)('GET:GET:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nl}[id]/schedule/+server.ts`)('POST:POST:1', 'publishing', 'newsletter.send', 'unit', COUNCIL_OR_IT),
  pub(`${nl}[id]/send-now/+server.ts`)('POST:POST:1', 'publishing', 'newsletter.send', 'unit', COUNCIL_OR_IT),
  pub(`${nl}[id]/wopi-token/+server.ts`)('GET:GET:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nlPages}+page.server.ts`)('load:load:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nlPages}lists/+page.server.ts`)('load:load:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nlPages}lists/[id]/+page.server.ts`)('load:load:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nlPages}new/+page.server.ts`)('load:load:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nlPages}[id]/+page.server.ts`)('load:load:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
  pub(`${nlPages}[id]/preview/+page.server.ts`)('load:load:1', 'publishing', 'newsletter.manage', 'unit', FINANCE),
]

const votes = (p: string): Gate => file(`${mod('votes')}${p}`)
const voteSites: CheckSite[] = [
  votes('routes/api/polls/+server.ts')('GET:GET:1', 'votes', 'gov.poll.use', 'customer', MEMBER),
  votes('routes/api/polls/+server.ts')('POST:POST:1', 'votes', 'gov.poll.create', 'unit', COUNCIL),
  votes('routes/api/polls/[id]/+server.ts')('GET:GET:1', 'votes', 'gov.poll.use', 'customer', MEMBER),
  votes('routes/api/polls/[id]/+server.ts')('POST:POST:1', 'votes', 'gov.poll.use', 'customer', MEMBER),
  votes('routes/api/polls/[id]/+server.ts')('fn:managerOrRefusal:1', 'votes', 'gov.poll.manage', 'unit', COUNCIL),
  votes('routes/api/polls/[id]/options/+server.ts')('GET:GET:1', 'votes', 'gov.poll.use', 'customer', MEMBER),
  votes('routes/polls/[id]/+page.server.ts')('load:load:1', 'votes', 'gov.poll.use', 'customer', MEMBER),
  votes('routes/polls/[id]/+page.server.ts')('load:load:2', 'votes', 'gov.poll.manage', 'unit', COUNCIL),
  votes('routes/votes/+page.server.ts')('load:load:1', 'votes', 'gov.votes.view', 'customer', MEMBER),
  votes('routes/votes/+page.server.ts')('load:load:2', 'votes', 'gov.poll.manage', 'unit', COUNCIL_OR_IT),
  votes('routes/votes/+page.server.ts')('action:create:1', 'votes', 'gov.poll.create', 'unit', COUNCIL),
]

// The finance leaf decides by the groups the app forwards in a header. Its tenant-wide configuration gate names the flat groups
// admin and it-admin (the finanzordnung signer config and the fiscal-year and sub-organisation-type configuration).
const financeSites: CheckSite[] = [
  file('modules/finance/src/http/routes.ts')('fn:isFinanceConfigAdmin:1', 'finance', 'fin.config.manage', 'customer', group('admin', 'it-admin'),
    'a group gate of the finance leaf (admin or it-admin), alongside the central finance unit scope that assertCentralOrConfigAdmin checks after it, which is no role or group; the other finance gates are the manifest-contributed capability helpers above'),
]

export const CHECK_MAP: readonly CheckSite[] = Object.freeze([
  ...DECLARATIONS,
  ...kernelLib,
  ...kernelPages,
  ...kernelApi,
  ...boardSites,
  ...calendarSites,
  ...contentSites,
  ...electionSites,
  ...fileSites,
  ...handoverSites,
  ...messagingSites,
  ...publishingSites,
  ...voteSites,
  ...financeSites,
])

/**
 * The sites that test the guest-only shape (`roles.length === 1 && roles[0] === Role.Guest`) and so break when a
 * right-based check replaces the role list. After the flip they decide as "no grant that carries files.use /
 * the write right": can(user, 'files.use', 'customer') false.
 */
export const GUEST_ONLY_SITES: readonly string[] = Object.freeze([
  `${mod('files')}routes/api/files/upload-chunk/+server.ts#fn:requireWrite:1`,
  `${mod('files')}routes/api/files/[...path]/+server.ts#fn:isGuestOnly:1`,
  `${mod('files')}routes/files/[...path]/+page.server.ts#fn:requireFolderThere:1`,
  `${mod('files')}routes/files/+page.svelte#script:readonly:1`,
  `${mod('files')}routes/files/[...path]/+page.svelte#script:readonly:1`,
  `${mod('calendar')}routes/calendar/+page.svelte#script:readonly:1`,
  `${UI}routes/api/protocols/[id]/wopi-token/+server.ts#GET:GET:1`,
])

/**
 * Gates that compare the caller with the TARGET of the act, not only the caller's own rights. The check map records the
 * caller's part (a right); the comparison itself has no catalogue right and must survive any conversion of the handler. The
 * coverage test pins that each pattern is still in its file and that no other file has the shape.
 */
export interface TargetDependentGate {
  /** a mapped check site of the same handler */
  site: string
  /** source of a regular expression that finds the comparison in the (comment-stripped) file */
  pattern: string
  reason: string
}

export const TARGET_DEPENDENT_GATES: readonly TargetDependentGate[] = Object.freeze([
  {
    site: `${UI}routes/api/members/[handle]/status/+server.ts#PATCH:PATCH:1`,
    pattern: String.raw`rankRefused\(\s*user\.roles\s*,`,
    reason: 'rank loop: the caller may only disable a person whose ranked roles the caller also holds, so a council admin cannot disable an it admin; a right of the caller alone (idt.person.manage) would drop it. The comparison is in gremion-ui/src/lib/server/members/status-rule.ts, which the member list shows the switch by. It decides while rights.mode.kernel is shadow (and while the roster is in the app); in decide mode the stricter combination of lib/rights/standing.ts replaces it: the caller holds idt.person.manage, a target with a live customer-scoped role needs a caller with a customer-scoped council_admin or it_admin grant, a target with it_admin needs a caller with it_admin (tested in shadow and in decide: an it admin can disable a council admin, a council admin cannot disable an it admin)',
  },
])
