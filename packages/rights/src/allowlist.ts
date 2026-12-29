// Role and group strings in the source tree that are NOT decisions of their own: vocabulary, labels, defaults, notification
// recipients, display lists, validation and data about folders or roles. The coverage test requires every file that
// compares a role or group name to be either in CHECK_MAP or listed here with its reason. A path ending in
// `/**` covers the directory. `packages/rights/src/**` is excluded from the scan itself.
//
// `hits` pins the number of scan hit lines the entry exempts (a directory entry: all its files together): a decision added to an
// exempt file later changes the count and fails the coverage test until it is read, mapped or listed.
//
// `deferred` marks the entries that DO hold a real refusal that no check site of its own maps (a declared page is decided by its
// #page site, a later unit converts the call); it names the unit that converts them, or says that the plan names none.
// The coverage test pins that list exactly, so an entry cannot slide into it, or out of it, unseen.

export interface AllowedFile {
  file: string
  reason: string
  /** the number of scan hit lines this entry exempts */
  hits: number
  /** set when the file holds a real refusal that a later unit maps or converts: the unit and what it converts */
  deferred?: string
}

export const ALLOWLIST: readonly AllowedFile[] = Object.freeze([
  {
    file: 'gremion-ui/src/lib/server/crumb-pages.ts', hits: 1,
    reason: 'display list: the top bar path links a page only where canAccess over the tenant page-access map would let the person in; the page guard decides the page itself',
  },
  { file: 'gremion-ui/src/auth.ts', hits: 1, reason: 'session builder: defaults an empty role list to guest' },
  {
    file: 'gremion-ui/src/hooks.server.ts', hits: 2,
    reason: 'session builder defaults: an empty role list is the guest role (the page guard moved to lib/rights/page-guard.ts)',
  },
  {
    file: 'gremion-ui/src/lib/rights/page-guard.ts', hits: 2,
    reason: 'the page guard: evaluates the roles the manifests declare for a page (canAccess over the tenant page-access map), as the old gate of a page that carries a right; every declared page is a #page site of the map',
  },
  {
    file: 'gremion-ui/src/lib/rights/check.ts', hits: 2,
    reason: 'the wrapper evaluates the old gate its caller passes (hasRole over the caller declared role); that gate is the caller own check site in the map',
  },
  { file: 'gremion-ui/src/lib/auth/index.ts', hits: 10, reason: 'the old ladder itself (hasRole, the hierarchy table, canAccess); frozen as packages/rights legacy.ts' },
  { file: 'gremion-ui/src/lib/auth/labels.ts', hits: 3, reason: 'display labels for role names' },
  { file: 'gremion-ui/src/lib/auth/types.ts', hits: 4, reason: 'the role enum: names, not decisions' },
  {
    file: 'gremion-ui/src/lib/server/tenant/provisioner/request-verify.ts', hits: 1,
    reason: 'refuses a request whose token carries none of the roles its caller passes: the council path passes the council switching roles (the same decision as the standing check mapped at council-verify.ts), the panel path passes the operator role of the platform realm, which is no customer role',
    deferred: 'none named in the plan (the token side of the council switch, decided at council-verify.ts, and the platform operator role): the owner is to be named at G1',
  },
  { file: 'gremion-ui/src/lib/server/tenant/provisioner/ops-realm-repair.ts', hits: 3, reason: 'compares the roles a realm holds with those of its template: names in a configuration, no decision about a person' },
  { file: 'gremion-ui/src/lib/server/tenant/provisioner/reconcile.ts', hits: 1, reason: 'realm reconcile: names the vorstand role it keeps in step' },
  { file: 'gremion-ui/src/lib/server/members/member-view.ts', hits: 8, reason: 'label tables that turn realm roles and groups into display words' },
  { file: 'gremion-ui/src/lib/server/members/status-rule.ts', hits: 2, reason: 'the rank comparison of the account status route, held by TARGET_DEPENDENT_GATES at its site; the member list reads the same rule to disable the switch' },
  { file: 'gremion-ui/src/lib/server/governance/role-holders.ts', hits: 1, reason: 'NOTIFY_ROLES: the recipients of council notices, not an access decision' },
  { file: 'gremion-ui/src/lib/server/roster/mapping.ts', hits: 7, reason: 'the realm vocabulary of the cutover (user management, U7): the five admin realm role names, their idt roles, the staff group names; the backfill and the realm projection read it, nothing here decides access' },
  { file: 'gremion-ui/src/routes/+error.svelte', hits: 3, reason: 'display only: picks the role label shown on an error page' },
  { file: 'gremion-ui/src/routes/module-off/[id]/+page.svelte', hits: 1, reason: 'display only: picks the wording of the module-off notice' },
  { file: 'gremion-ui/src/routes/members/+page.svelte', hits: 1, reason: 'display only: filters the rendered member list by a role label' },
  { file: 'gremion-ui/src/lib/components/members/PendingList.svelte', hits: 1, reason: 'display only: the roles an open invitation gives to the invited person, shown as read or not readable; not the roles of the viewer' },
  { file: 'modules/calendar/app/lib/components/calendar/AgendaList.svelte', hits: 1, reason: 'a local map that happens to be named groups (agenda grouping by day)' },
  { file: 'modules/handover/app/lib/components/handover/TrackAdminPanel.svelte', hits: 1, reason: 'role here is a committee office, not a realm role' },
  { file: 'modules/files/app/lib/server/files/provisioning/nextcloud-subsystem.ts', hits: 3, reason: 'folder group names of the file service, not user groups' },
  { file: 'modules/files/app/lib/server/files/unit-folders.ts', hits: 1, reason: 'folder group names of the file service, not user groups' },
  {
    file: 'modules/finance/src/store/index.ts', hits: 2,
    reason: 'one column list names an auditor field (data); the other hit is the signature-stage eligibility check, which compares the forwarded groups with the required group of the stage: a real refusal',
    deferred: 'U16 (the finance bridge: the per-stage group eligibility of a signature stage)',
  },
  { file: 'packages/provisioning/**', hits: 6, reason: 'role vocabulary of the realm and of provisioning requests, and the input validation that a new customer names one it-admin and one council-admin' },
])
