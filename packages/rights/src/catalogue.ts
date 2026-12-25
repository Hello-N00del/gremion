// The rights catalogue: every right the product knows, one id space shared by the kernel API
// (idt.capability is synced from this list) and the app (can()). A right is "module.action";
// kernel rights start with "idt.". Pure data, no imports.
//
// Level: c = customer (only a customer-scoped role held in the administration body carries it),
//        u = unit (needs the committee), a = any unit (held if any live grant anywhere carries it).
// Statute-bound rights are facts of the roster (votes, counts for quorum, holds an office); they are
// never part of a role, an office bundle or a per-person grant.

export const RIGHT_KEY_PATTERN = /^[a-z][a-z_]{1,39}\.[a-z][a-z_.]{0,79}$/

export type Level = 'c' | 'u' | 'a'

// [key, level, privileged, statuteBound, labelDe, labelEn]
// The module key is derived from the key prefix (see MODULE_OF_PREFIX), except for the meeting rights of the governance core.
const RAW = [
  // kernel (idt.*): no module, always decided
  ['idt.public.read', 'a', false, false, 'Öffentliche Seiten sehen', 'See public pages'],
  ['idt.body.read', 'a', false, false, 'Gremien lesen', 'Read committees'],
  ['idt.members.view', 'a', false, false, 'Mitglieder sehen', 'See members'],
  ['idt.membership.manage', 'u', true, false, 'Mitgliedschaften verwalten', 'Manage memberships'],
  ['idt.structure.manage', 'u', true, false, 'Gremienstruktur verwalten', 'Manage committee structure'],
  ['idt.person.manage', 'c', true, false, 'Personen verwalten', 'Manage people'],
  ['idt.invite.send', 'u', false, false, 'Personen einladen', 'Invite people'],
  ['idt.role.manage', 'u', true, false, 'Rollen und Ämter verwalten', 'Manage roles and offices'],
  ['idt.grant.manage', 'u', true, false, 'Rechte vergeben', 'Grant rights'],
  ['idt.grant.read', 'u', false, false, 'Rechtevergabe einsehen', 'See granted rights'],
  ['idt.audit.read', 'u', false, false, 'Änderungsprotokoll lesen', 'Read the change log'],
  ['idt.settings.manage', 'c', false, false, 'Einstellungen verwalten', 'Manage settings'],
  ['idt.system.read', 'c', false, false, 'Systemstatus sehen', 'See system status'],
  ['idt.portal.manage', 'c', false, false, 'Portal verwalten', 'Manage the portal'],
  ['idt.module.switch', 'c', false, false, 'Module ein- und ausschalten', 'Switch modules on and off'],
  ['idt.erasure.manage', 'c', false, false, 'Löschungen verwalten', 'Manage erasures'],
  ['idt.groups.manage', 'c', false, false, 'Gruppen verwalten', 'Manage groups'],
  ['idt.protocol.write', 'u', false, false, 'Protokolle schreiben', 'Write protocols'],
  ['idt.protocol.publish', 'u', false, false, 'Protokolle veröffentlichen', 'Publish protocols'],
  ['idt.protocol.challenge', 'a', false, false, 'Beschlüsse anfechten', 'Challenge resolutions'],
  ['idt.beschluesse.manage', 'u', false, false, 'Beschlüsse verwalten', 'Manage resolutions'],
  ['idt.retained.read', 'a', false, false, 'Aufbewahrte Unterlagen lesen', 'Read retained records'],
  ['idt.search.admin', 'c', false, false, 'Verwaltungssuche nutzen', 'Use the administration search'],
  ['idt.profile.edit', 'a', false, false, 'Eigenes Profil bearbeiten', 'Edit the own profile'],
  ['idt.access_records.read', 'c', false, false, 'Zugriffsprotokolle lesen', 'Read access records'],
  // board
  ['brd.board.use', 'a', false, false, 'Aufgabenboard nutzen', 'Use the task board'],
  ['brd.board.administer', 'u', false, false, 'Aufgabenboard verwalten', 'Administer the task board'],
  ['brd.scope.all', 'c', false, false, 'Alle Boards sehen', 'See all boards'],
  ['brd.card.own', 'u', false, false, 'Aufgaben besitzen', 'Own cards'],
  ['brd.card.be_assigned', 'u', false, false, 'Aufgaben zugewiesen bekommen', 'Be assigned cards'],
  // calendar
  ['cal.event.view', 'a', false, false, 'Termine sehen', 'See events'],
  ['cal.event.create', 'a', false, false, 'Termine anlegen', 'Create events'],
  ['cal.event.manage', 'u', false, false, 'Termine verwalten', 'Manage events'],
  ['cal.settings.manage', 'u', false, false, 'Kalendereinstellungen verwalten', 'Manage calendar settings'],
  ['cal.settings.shared', 'c', false, false, 'Gemeinsame Kalendereinstellungen verwalten', 'Manage shared calendar settings'],
  ['cal.automation.minutes', 'a', false, false, 'Protokoll-Automatik nutzen', 'Use the minutes automation'],
  // governance: the votes and poll rights belong to the votes module, the meeting rights to the core (CORE_GOVERNANCE_RIGHTS)
  ['gov.votes.view', 'a', false, false, 'Abstimmungen sehen', 'See votes'],
  ['gov.poll.use', 'a', false, false, 'Umfragen nutzen', 'Use polls'],
  ['gov.poll.create', 'u', false, false, 'Umfragen anlegen', 'Create polls'],
  ['gov.poll.manage', 'u', false, false, 'Umfragen verwalten', 'Manage polls'],
  ['gov.nonpublic.read', 'u', false, false, 'Nichtöffentliches lesen', 'Read non-public material'],
  ['gov.agenda_item.propose', 'u', false, false, 'Tagesordnungspunkte vorschlagen', 'Propose agenda items'],
  ['gov.motion.propose', 'u', false, false, 'Anträge stellen', 'Propose motions'],
  ['gov.protocol.take', 'u', false, false, 'Protokoll führen', 'Take the minutes'],
  ['gov.meeting.chair', 'u', false, false, 'Sitzung leiten', 'Chair the meeting'],
  ['gov.vote.cast', 'u', false, true, 'Stimmberechtigt sein', 'Hold a vote'],
  ['gov.quorum.count', 'u', false, true, 'Für die Beschlussfähigkeit zählen', 'Count for the quorum'],
  ['gov.office.hold', 'u', false, true, 'Ein Amt innehaben', 'Hold an office'],
  ['gov.portfolio.hold', 'u', false, true, 'Ein Ressort innehaben', 'Hold a portfolio'],
  // elections
  ['elections.view', 'a', false, false, 'Wahlen sehen', 'See elections'],
  ['elections.create', 'u', false, false, 'Wahlen anlegen', 'Create elections'],
  ['elections.manage', 'u', false, false, 'Wahlen verwalten', 'Manage elections'],
  // content
  ['content.view', 'a', false, false, 'Inhalte sehen', 'See content'],
  ['content.author', 'u', false, false, 'Inhalte verfassen', 'Author content'],
  ['content.publish', 'u', false, false, 'Inhalte veröffentlichen', 'Publish content'],
  ['content.publish.instagram', 'u', false, false, 'Auf Instagram veröffentlichen', 'Publish to Instagram'],
  ['content.news.manage', 'c', false, false, 'Neuigkeiten verwalten', 'Manage news'],
  // files
  ['files.use', 'a', false, false, 'Dateien nutzen', 'Use files'],
  ['files.groups.manage', 'c', false, false, 'Dateigruppen verwalten', 'Manage file groups'],
  ['files.retained.read', 'a', false, false, 'Aufbewahrte Dateien lesen', 'Read retained files'],
  // messaging
  ['messages.use', 'a', false, false, 'Nachrichten nutzen', 'Use messaging'],
  ['messages.rooms.manage', 'u', false, false, 'Räume verwalten', 'Manage rooms'],
  ['messages.rooms.delete', 'c', false, false, 'Räume löschen', 'Delete rooms'],
  // publishing
  ['newsletter.manage', 'u', false, false, 'Newsletter verwalten', 'Manage newsletters'],
  ['newsletter.send', 'u', false, false, 'Newsletter versenden', 'Send newsletters'],
  // handover
  ['handover.use', 'a', false, false, 'Übergabe nutzen', 'Use handover'],
  ['handover.admin', 'c', false, false, 'Übergabe verwalten', 'Administer handover'],
  // vault
  ['vault.use', 'a', false, false, 'Tresor nutzen', 'Use the vault'],
  // finance
  ['fin.expense.approve', 'a', true, false, 'Ausgaben freigeben', 'Approve expenses'],
  ['fin.ledger.read', 'a', false, false, 'Buchführung lesen', 'Read the ledger'],
  ['fin.config.manage', 'a', false, false, 'Finanzkonfiguration verwalten', 'Manage the finance configuration'],
  ['fin.budget.edit', 'a', false, false, 'Haushalt bearbeiten', 'Edit the budget'],
  ['fin.budget.approve', 'a', false, false, 'Haushalt freigeben', 'Approve the budget'],
] as const

export type RightKey = (typeof RAW)[number][0]

/**
 * The meeting rights of the governance core: gov.* rights that belong to no module, so they are decided whether or not the
 * votes module is enabled. A gov.* right that is not named here belongs to votes.
 */
const CORE_GOVERNANCE_RIGHTS: ReadonlySet<string> = new Set<RightKey>([
  'gov.nonpublic.read', 'gov.agenda_item.propose', 'gov.motion.propose', 'gov.protocol.take', 'gov.meeting.chair',
  'gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold',
])

/**
 * The fixed owner id of the meeting rights in idt.capability.module_id, where every key outside idt.* carries an id. It is
 * md5('gremion-module:governance') read as a uuid; no plt.module row carries it.
 */
export const CORE_GOVERNANCE_OWNER_ID = 'db14827c-da8c-c48c-d80e-caa8fb89f3c7'

/** Module of a right, by key prefix. Kernel rights (idt.) and the meeting rights of the governance core belong to no module. */
const MODULE_OF_PREFIX: Readonly<Record<string, string | null>> = {
  idt: null,
  brd: 'board',
  cal: 'calendar',
  gov: 'votes',
  elections: 'elections',
  content: 'content',
  files: 'files',
  messages: 'messaging',
  newsletter: 'publishing',
  handover: 'handover',
  vault: 'vault',
  fin: 'finance',
}

export interface RightDef {
  key: RightKey
  moduleKey: string | null
  level: Level
  privileged: boolean
  statuteBound: boolean
  /** True for rights only the customer-scoped vendor bundles carry (fin.*, the retained readers); an office may still carry them. */
  customerOnlyBundle: boolean
  labelDe: string
  labelEn: string
}

const CUSTOMER_ONLY = (key: string): boolean => key.startsWith('fin.') || key === 'idt.retained.read' || key === 'files.retained.read'

function moduleOf(key: string): string | null {
  if (CORE_GOVERNANCE_RIGHTS.has(key)) return null
  const prefix = key.slice(0, key.indexOf('.'))
  const m = MODULE_OF_PREFIX[prefix]
  if (m === undefined) throw new Error(`rights catalogue: no module for prefix ${prefix} (${key})`)
  return m
}

export const RIGHTS: readonly RightDef[] = Object.freeze(
  RAW.map(([key, level, privileged, statuteBound, labelDe, labelEn]): RightDef =>
    Object.freeze({ key, moduleKey: moduleOf(key), level, privileged, statuteBound, customerOnlyBundle: CUSTOMER_ONLY(key), labelDe, labelEn })),
)

const BY_KEY: ReadonlyMap<string, RightDef> = new Map(RIGHTS.map((r) => [r.key, r]))

export const rightDef = (key: string): RightDef | undefined => BY_KEY.get(key)
export const isRightKey = (key: string): key is RightKey => BY_KEY.has(key)

/** The rights every signed-in or anonymous caller holds without any grant. */
/** The kind key of the customer's administration body (idt.body.kind_key): where the customer-wide roles are held. */
export const ADMINISTRATION_BODY_KIND = 'verwaltung'

export const FLOOR_RIGHTS: readonly RightKey[] = Object.freeze(['idt.public.read', 'cal.event.view'] as RightKey[])
