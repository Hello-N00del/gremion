<script lang="ts">
  import { currentIntlTag } from '$lib/i18n/format'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { invalidateAll, goto } from '$app/navigation'
  import { lang, t } from '$lib/i18n'
  import { Dialog, DialogHeader, DialogTitle } from '$lib/components/ui/dialog'
  import { DateTimeFieldDe } from '$lib/components/ui/date-field'
  import { buildRevokeRequest } from '$lib/governance/recall-action'
  import { unitKindLabel } from '$lib/governance/unit-kind-label'
  import { onMount } from 'svelte'
  import Icon from '$lib/components/ui/Icon.svelte'
  import BasisFields from '$lib/components/members/BasisFields.svelte'
  import GroupMemberSetting from './GroupMemberSetting.svelte'
  import BulkEndDialog, { type BulkEndInput, type OfficeHolder } from '$lib/components/members/BulkEndDialog.svelte'
  import EditCommitteeDialog, { type CommitteeEdit } from './EditCommitteeDialog.svelte'
  import { folderCanCarry } from '$lib/governance/folder-name'
  import TermBadge from '$lib/components/members/TermBadge.svelte'
  import { basisBody, basisProblem, emptyBasis, type BasisInput } from '$lib/components/members/basis'
  import { FIELD, answerText, isStepUp, isSignInAgain, type CameBack, warningTexts, type AnswerBody } from '$lib/components/members/member-answers'
  import { leaveForStepUp, takeKept, toUrl } from '$lib/components/members/step-up-return'

  let { data, navigate = toUrl }: { data: PageData; navigate?: (url: string) => void } = $props()

  // Where the roster is kept (user management). `kernel`: a standing is chosen for every added person, the roster shows who votes, and the roster
  // controls follow the right in this committee. Otherwise the page is as it always was and the old role decides.
  const kernel = $derived(data.roster === 'kernel')
  const canEditRoster = $derived(kernel ? (data.rights?.editRoster ?? false) : data.isAdmin)
  const canEditStructure = $derived(kernel ? (data.rights?.editStructure ?? false) : data.isAdmin)
  // deleting and setting the services up again: the old role, narrowed where the server says the right is missing
  const canEditUnit = $derived(data.isAdmin && data.rights?.editUnit !== false)

  // Phones, kernel roster: the controls of a row are 44 px targets (the rows themselves are cards below 640 px, see app.css).
  const touch = $derived(kernel ? 'min-h-[var(--touch-target-min)] min-w-[var(--touch-target-min)]' : '')
  // a text field below 16 px makes a phone zoom into it
  const fieldSize = $derived(kernel ? 'min-h-[var(--touch-target-min)] text-base' : 'text-sm')
  const dateSize = $derived(kernel ? '[&_input]:min-h-[var(--touch-target-min)] [&_input]:text-base [&_button]:min-h-[var(--touch-target-min)] [&_button]:min-w-[var(--touch-target-min)]' : '')

  // What a write that was done still has to say.
  let rosterNotices = $state<string[]>([])

  // The trip to the second factor and back: what was typed waits in the tab, one mark per committee.
  const keptName = $derived(`committee.${data.committee.id}`)
  let cameBack = $state<CameBack>(false)
  /** True when the answer asks for a trip (second factor, or signing in again) and the page leaves for it. Back from the same trip, it says so instead. */
  function leftForStepUp(status: number, body: AnswerBody, kept: object): boolean {
    const trip = isStepUp(status, body) ? 'step-up' : isSignInAgain(status, body) ? 'confirm' : null
    // any other answer ends the trip that led here: a later demand is followed again
    if (trip === null) {
      cameBack = false
      return false
    }
    if (cameBack === (trip === 'confirm' ? 'confirm' : true)) return false
    leaveForStepUp(keptName, kept, `/members/committees/${data.committee.id}`, navigate, trip)
    return true
  }
  const failureText = (status: number, body: AnswerBody, fallback: string): string => {
    if (isStepUp(status, body) && cameBack === true) {
      cameBack = false
      return $t('members.admin.detail.step_up_unconfirmed')
    }
    if (isSignInAgain(status, body)) cameBack = false
    return answerText(status, body, $t, fallback)
  }

  // The roster is shown from local state that starts as the loaded data (a writable $derived):
  // a successful add, remove, assign or recall updates the rows at once, and the next load
  // (invalidateAll) replaces them with the server's copy. A failed call changes nothing here.
  let members = $derived(data.members)
  let roles = $derived(data.roles)

  // ── Add-member panel state ─────────────────────────────────────────────────
  let showAddMember = $state(false)
  let memberSearch = $state('')
  let memberResults = $state<Array<{ id: string; name: string; email: string }>>([])
  let memberSearchLoading = $state(false)
  let memberAddError = $state('')
  // The search finds any part of a name or an e-mail address. In the app it is GET /api/users, from one character on; on the kernel roster it is this
  // committee's own lookup, which answers whoever may add members here: at least one word of three characters, and a short page of names.
  const searchMax = $derived(kernel ? 5 : 10)
  // What the last finished search came to. The panel reports on a search only once it ran for the term
  // in the field: 'empty' = nothing was typed, 'none' = nobody matches, 'all-members' = everyone who
  // matches belongs to this committee already. Editing the term takes the report away.
  let memberSearchOutcome = $state<'' | 'empty' | 'short' | 'none' | 'all-members'>('')
  // The answer filled the page that was asked for, so more people may match than it lists.
  let memberSearchCapped = $state(false)

  function clearMemberSearchReport() {
    memberSearchOutcome = ''
    memberSearchCapped = false
  }

  // Only the newest search may fill the panel. Starting a search (Enter works while one is still
  // loading) cancels the one in flight, so the second term is never dropped and an old answer never
  // lands over a newer one.
  let memberSearchSeq = 0
  let memberSearchAbort: AbortController | null = null

  async function searchUsers() {
    const mine = ++memberSearchSeq
    memberSearchAbort?.abort()
    memberSearchAbort = null
    const term = memberSearch.trim()
    clearMemberSearchReport()
    memberAddError = ''
    if (!term) { memberResults = []; memberSearchOutcome = 'empty'; memberSearchLoading = false; return }
    if (kernel && !term.split(/[\s*"]+/).some((w) => w.length >= 3)) { memberResults = []; memberSearchOutcome = 'short'; memberSearchLoading = false; return }
    const controller = new AbortController()
    memberSearchAbort = controller
    memberSearchLoading = true
    try {
      const lookup = kernel
        ? `/members/committees/${data.committee.id}/candidates?search=${encodeURIComponent(term)}&max=${searchMax}`
        : `/api/users?search=${encodeURIComponent(term)}&slim=true&max=${searchMax}`
      const res = await fetch(lookup, { signal: controller.signal })
      if (mine !== memberSearchSeq) return
      if (!res.ok) { memberAddError = $t('members.searchFailed2', { status: res.status }); return }
      const body = await res.json()
      // A newer search started while the answer was on its way, or the term was edited: it is not an
      // answer to what the field shows.
      if (mine !== memberSearchSeq || memberSearch.trim() !== term) return
      // the committee's lookup answers { id, name }, the app's member search the account fields
      const hits: Array<{ id: string; name?: string; email?: string; firstName?: string; lastName?: string; username?: string }> = body.data ?? []
      const existingIds = new Set(members.map((m) => m.user_keycloak_id))
      memberResults = hits
        .filter((u) => !existingIds.has(u.id))
        .map((u) => ({
          id: u.id,
          email: u.email ?? '',
          name: kernel
            ? u.name || $t('members.admin.committee.person_unknown')
            : [u.firstName, u.lastName].filter(Boolean).join(' ') || u.username || u.email || u.id,
        }))
      memberSearchCapped = hits.length >= searchMax
      memberSearchOutcome = memberResults.length > 0 ? '' : hits.length > 0 ? 'all-members' : 'none'
    } catch (err) {
      // A search that a newer one replaced is no failure. Anything else (network down, an answer that
      // is not JSON) is shown, without echoing the term, and logged.
      if (mine !== memberSearchSeq) return
      memberAddError = $t('members.searchFailed')
      console.warn('[committee-members] member search failed:', err instanceof Error ? err.message : 'unknown error')
    } finally {
      if (mine === memberSearchSeq) {
        memberSearchLoading = false
        memberSearchAbort = null
      }
    }
  }

  // ── Standing (kernel roster): chosen on purpose, never preset ─────────────
  type Standing = '' | 'elected' | 'voting' | 'non_voting'
  let standing = $state<Standing>('')
  let addBasis = $state<BasisInput>(emptyBasis())
  // an elected member names the basis of the election; a note or a reference without a kind would be lost, so it asks for the kind too
  const addBasisRules = $derived({ kind: standing === 'elected' || addBasis.note.trim() !== '' || addBasis.ref.trim() !== '' })
  const standingReady = $derived(standing === 'non_voting' || (standing !== '' && basisProblem(addBasis, addBasisRules) === null))
  // the next person starts empty
  function clearStanding() {
    standing = ''
    addBasis = emptyBasis()
  }

  function addBody(userKeycloakId: string) {
    if (!kernel) return { userKeycloakId, membershipType: newMemberType, termStart: null, termEnd: null }
    const basis = standing === 'non_voting' ? null : basisBody(addBasis)
    return {
      userKeycloakId,
      membershipType: standing === 'elected' ? 'elected' : 'unelected',
      voting: standing !== 'non_voting',
      termStart: null,
      termEnd: null,
      ...(basis ? { basis } : {}),
    }
  }

  async function addMemberById(userKeycloakId: string) {
    if (kernel && !standingReady) return
    memberAddError = ''
    rosterNotices = []
    const sent = addBody(userKeycloakId)
    let res: Response
    try {
      res = await fetch(`/api/governance/committees/${data.committee.id}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sent),
      })
    } catch {
      // the person may have been added: on the kernel roster the sentence says to look first
      memberAddError = kernel ? $t('members.admin.detail.connection') : $t('members.connectionErrorPleaseTry')
      return
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      const found = memberResults.find((u) => u.id === userKeycloakId)
      if (leftForStepUp(res.status, body, { add: { found, standing, basis: addBasis } })) return
      memberAddError = failureText(res.status, body, $t('settings.errorWithStatus', { status: res.status }))
      return
    }
    // F1-FIX-10-K / K2#7: a 207 means the member row exists but provisioning
    // failed in some service; show that instead of a silent success.
    const result = await res.json().catch(() => ({}))
    if (result?.success === false) {
      memberAddError = result.error ?? $t('members.provisioningIncomplete')
    }
    rosterNotices = warningTexts(result ?? {}, $t)
    // The member row exists (201, or 207 with a provisioning problem): list it now.
    const added = memberResults.find((u) => u.id === userKeycloakId)
    if (!members.some((m) => m.user_keycloak_id === userKeycloakId)) {
      members = [...members, {
        id: `new-${userKeycloakId}`,
        org_unit_id: data.committee.id,
        user_keycloak_id: userKeycloakId,
        membership_type: sent.membershipType as 'elected' | 'unelected' | 'employee',
        term_start: null,
        term_end: null,
        // the kernel request names the vote; in the app a new member votes
        voting: 'voting' in sent ? sent.voting : true,
        joined_at: new Date(),
        displayName: added?.name ?? userKeycloakId,
      }]
    }
    memberResults = memberResults.filter((u) => u.id !== userKeycloakId)
    memberSearch = ''
    cameBack = false
    clearStanding()
    await invalidateAll()
  }

  // ── Member type selector ──────────────────────────────────────────────────
  let newMemberType = $state<'elected' | 'unelected' | 'employee'>('unelected')

  // ── Provisioning retry ────────────────────────────────────────────────────
  let retrying = $state(false)
  async function retryProvision() {
    retrying = true
    try {
      const res = await fetch(`/api/governance/committees/${data.committee.id}/provision`, { method: 'POST' })
      if (res.ok) await invalidateAll()
    } finally {
      retrying = false
    }
  }
  const hasFailed = $derived(data.resources.some((r) => r.status === 'failed'))

  // ── Files folder: offered to a committee that has none ────────────────────
  let folderAsk = $state(false)
  let folderBusy = $state(false)
  // What the last press came to, on the committee it was made for.
  let folderAnswer = $state<{ unitId: string; text: string; failed: boolean } | null>(null)
  const folderSaid = $derived(folderAnswer?.unitId === data.committee.id ? folderAnswer : null)

  async function createFolder() {
    folderAsk = false
    if (folderBusy) return
    folderBusy = true
    folderAnswer = null
    const unitId = data.committee.id
    try {
      const res = await fetch(`/members/committees/${unitId}/folder`, { method: 'POST' })
      const body = (await res.json().catch(() => ({}))) as AnswerBody & { state?: string }
      if (body.state === 'created') folderAnswer = { unitId, text: $t('members.admin.committee.folder.created'), failed: false }
      else if (body.state === 'later') folderAnswer = { unitId, text: $t('members.admin.committee.folder.later'), failed: false }
      // a missing session is answered with the sign-in page
      else if (res.redirected) folderAnswer = { unitId, text: $t('api.rights.unauthorized'), failed: true }
      else folderAnswer = { unitId, text: answerText(res.status, body, $t, $t('members.admin.committee.folder.failed')), failed: true }
      rosterNotices = warningTexts(body, $t)
      await invalidateAll()
    } catch {
      // the request may have reached the server; pressing again makes no second folder
      folderAnswer = { unitId, text: $t('members.admin.committee.folder.failed'), failed: true }
    } finally {
      folderBusy = false
    }
  }

  // ── Delete committee ──────────────────────────────────────────────────────
  let deleteError = $state('')
  let removeError = $state('')
  let deleting = $state(false)
  let removingId = $state<string | null>(null)
  // The person whose removal waits for its confirmation, and the unit delete's dialog.
  let removeTarget = $state<{ id: string; name: string } | null>(null)
  let deleteDialogOpen = $state(false)
  // What this unit is called in running text: its own label, else its kind ("Gruppe", "Referat", ...).
  const kindLabel = $derived(unitKindLabel(data.committee, data.kindCatalogLabel))
  // who may see the committee (governance/visibility.ts): said under its name, and chosen in the edit dialog
  const open = $derived(data.committee.visibility === 'all_members')

  async function removeMember(memberId: string) {
    if (removingId) return
    removingId = memberId
    removeError = ''
    try {
      const res = await fetch(`/api/governance/committees/${data.committee.id}/members/${memberId}`, { method: 'DELETE' })
      const body = await res.json().catch(() => ({}))
      if (res.ok) {
        // K2#7: 207 + success:false = removed, but provisioning failed somewhere.
        if (body?.success === false) removeError = body.error ?? $t('members.provisioningIncomplete')
        rosterNotices = warningTexts(body, $t)
        cameBack = false
        members = members.filter((m) => m.user_keycloak_id !== memberId)
        await invalidateAll()
      } else {
        const name = members.find((m) => m.user_keycloak_id === memberId)?.displayName ?? ''
        if (leftForStepUp(res.status, body, { remove: { id: memberId, name } })) return
        removeError = failureText(res.status, body, $t('members.memberCouldNotBe', { status: res.status }))
      }
    } catch {
      removeError = $t('members.connectionErrorPleaseTry')
    } finally {
      removingId = null
    }
  }

  // ── Recall (Abberufung) ───────────────────────────────────────────────────
  let recallTarget = $state<{ roleId: string; roleName: string; holderName: string } | null>(null)
  let recallReason = $state('')
  let recallError = $state('')
  let recalling = $state(false)

  function openRecall(roleId: string, roleName: string, holderName: string) {
    recallTarget = { roleId, roleName, holderName }
    recallReason = ''
    recallError = ''
  }

  async function confirmRecall() {
    if (!recallTarget || recalling || !recallReason.trim()) return
    recalling = true
    recallError = ''
    try {
      const req = buildRevokeRequest(data.committee.id, recallTarget.roleId, recallReason)
      const res = await fetch(req.url, {
        method: req.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
      })
      if (res.ok) {
        const body = await res.json().catch(() => ({}))
        const recalledRoleId = recallTarget.roleId
        roles = roles.map((r) => (r.id === recalledRoleId ? { ...r, currentAssignment: null } : r))
        recallTarget = null
        cameBack = false
        rosterNotices = warningTexts(body, $t)
        if (body?.groupsReconciled === false) {
          // The recall is recorded; only the module-group cleanup failed.
          alert($t('members.removalSavedButMember'))
        }
        await invalidateAll()
      } else {
        const body = await res.json().catch(() => ({}))
        if (leftForStepUp(res.status, body, { recall: { ...recallTarget, reason: recallReason } })) return
        recallError = failureText(res.status, body, $t('members.removalFromOfficeFailed', { status: res.status }))
      }
    } catch {
      recallError = $t('members.connectionErrorPleaseTry')
    } finally {
      recalling = false
    }
  }

  // ── Assign an office (Amt zuweisen) ───────────────────────────────────────
  // Uses the roles/:roleId/assign endpoint (CouncilAdmin only, enforced there). Clearing an
  // office is the recall above ("Abberufen"), which records a reason.
  let assignTarget = $state<{ roleId: string; roleName: string } | null>(null)
  let assignUserId = $state('')
  // The term as ISO dates (YYYY-MM-DD). The fields show and take German order and leave '' here
  // while the typed text is not a real date, so an unreadable or reversed term is never sent.
  let assignStart = $state('')
  let assignEnd = $state('')
  const assignTermValid = $derived(assignStart !== '' && assignEnd !== '' && assignEnd > assignStart)
  let assignError = $state('')
  let assignNotice = $state('')
  let assigning = $state(false)

  function isoDate(d: Date) {
    return d.toISOString().slice(0, 10)
  }

  function openAssign(roleId: string, roleName: string) {
    const start = new Date()
    const end = new Date(start)
    end.setUTCFullYear(end.getUTCFullYear() + 1)
    assignTarget = { roleId, roleName }
    assignUserId = ''
    assignStart = isoDate(start)
    assignEnd = isoDate(end)
    assignError = ''
  }

  async function confirmAssign() {
    if (!assignTarget || assigning || !assignUserId || !assignTermValid) return
    assigning = true
    assignError = ''
    try {
      const target = assignTarget
      const userId = assignUserId
      const res = await fetch(`/api/governance/committees/${encodeURIComponent(data.committee.id)}/roles/${encodeURIComponent(target.roleId)}/assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userKeycloakId: userId, startDate: assignStart, endDate: assignEnd }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body?.data) {
        if (leftForStepUp(res.status, body, { assign: { ...target, userId, start: assignStart, end: assignEnd } })) return
        assignError = failureText(res.status, body, $t('members.assignmentFailed', { status: res.status }))
        return
      }
      cameBack = false
      rosterNotices = warningTexts(body, $t)
      const holder = members.find((m) => m.user_keycloak_id === userId)
      roles = roles.map((r) =>
        r.id === target.roleId
          ? { ...r, currentAssignment: { ...body.data, displayName: holder?.displayName ?? userId } }
          : r
      )
      assignTarget = null
      assignNotice = body.groupsReconciled === false
        ? $t('members.officeAssignedButGroup')
        : ''
      await invalidateAll()
    } catch {
      assignError = $t('members.connectionErrorPleaseTry')
    } finally {
      assigning = false
    }
  }

  async function deleteCommittee() {
    deleteDialogOpen = false
    deleteError = ''
    deleting = true
    try {
      const res = await fetch(`/api/governance/committees/${data.committee.id}`, { method: 'DELETE' })
      if (res.status === 207) {
        const body = await res.json().catch(() => ({}))
        deleteError = body?.error ?? $t('members.partialFailureDuringDeletion')
        rosterNotices = warningTexts(body, $t)
        cameBack = false
        return
      }
      if (res.ok) {
        await goto('/members')
        return
      }
      const body = await res.json().catch(() => ({}))
      if (leftForStepUp(res.status, body, { deleteUnit: true })) return
      deleteError = failureText(res.status, body, $t('members.deletionFailed', { status: res.status }))
    } catch {
      deleteError = $t('members.connectionErrorPleaseTry')
    } finally {
      deleting = false
    }
  }

  // Who votes, by person (kernel roster: an office holder is a member, so his row reads it from here too).
  const votingOf = $derived(new Map(members.map((m) => [m.user_keycloak_id, m.voting])))

  // The people an office can be given to. In the kernel an office that is filled by election takes elected members only; the server refuses the rest.
  const assignElectedOnly = $derived(kernel && (roles.find((r) => r.id === assignTarget?.roleId)?.is_elected ?? false))
  const assignCandidates = $derived(assignElectedOnly ? members.filter((m) => m.membership_type === 'elected') : members)

  // ── Ending offices (kernel roster): one dialog for one term or for many ─────
  const held = $derived<OfficeHolder[]>(
    roles.flatMap((r) => (r.currentAssignment ? [{ tenureId: r.currentAssignment.id, office: r.name, name: r.currentAssignment.displayName ?? '' }] : []))
  )
  let bulk = $state<{ preselected: string[]; initial?: BulkEndInput; back?: CameBack } | null>(null)

  async function bulkEnded(notices: string[]) {
    bulk = null
    cameBack = false
    rosterNotices = notices
    await invalidateAll()
  }

  // ── Rename and move ───────────────────────────────────────────────────────
  let editing = $state<{ initial?: CommitteeEdit; back?: boolean } | null>(null)
  // The rename that was just saved, for what does not follow a new name.
  let renamed = $state<{ unitId: string; name: string } | null>(null)
  const renamedHere = $derived(renamed !== null && renamed.unitId === data.committee.id ? renamed.name : null)
  const hasRoom = $derived(data.resources.some((r) => r.subsystem === 'matrix' && r.made))
  // `never`: the folder cannot take the name (the server leaves it and holds the step as done, so the name is looked at here). `later`: it is due.
  const folderNote = $derived.by(() => {
    const folder = data.resources.find((r) => r.subsystem === 'nextcloud')
    if (renamedHere === null || folder === undefined) return null
    if (!folderCanCarry(renamedHere)) return 'never'
    return folder.status === 'ok' ? null : 'later'
  })

  async function committeeSaved(saved: { renamedTo: string | null; notices: string[] }) {
    editing = null
    cameBack = false
    renamed = saved.renamedTo === null ? null : { unitId: data.committee.id, name: saved.renamedTo }
    rosterNotices = [...new Set([$t('members.admin.committee.edit.saved'), ...saved.notices])]
    await invalidateAll()
  }

  // Back from the second factor: the same dialog, filled in as it was left.
  interface Kept {
    bulk?: BulkEndInput
    add?: { found?: { id: string; name: string; email: string }; standing: Standing; basis: BasisInput }
    assign?: { roleId: string; roleName: string; userId: string; start: string; end: string }
    recall?: { roleId: string; roleName: string; holderName: string; reason: string }
    remove?: { id: string; name: string }
    deleteUnit?: boolean
    groupRole?: string
    edit?: CommitteeEdit
    /** set when the trip was signing in again, not the second factor */
    viaConfirm?: boolean
  }
  // the group setting as it was chosen before the trip to the second factor
  let groupChoice = $state<string | undefined>()

  async function groupSaved(notices: string[]) {
    groupChoice = undefined
    cameBack = false
    rosterNotices = notices
    await invalidateAll()
  }

  onMount(() => {
    const kept = takeKept<Kept>(`committee.${data.committee.id}`)
    // the second factor is asked for in kernel mode only; signing in again before a deletion in both modes
    if (kept === null || (data.roster !== 'kernel' && !kept.viaConfirm)) return
    cameBack = kept.viaConfirm ? 'confirm' : true
    const back = $t('members.admin.detail.step_up_back')
    if (kept.bulk) {
      bulk = { preselected: [], initial: kept.bulk, back: cameBack }
      rosterNotices = [back]
    } else if (kept.add?.found) {
      showAddMember = true
      memberResults = [kept.add.found]
      standing = kept.add.standing
      addBasis = kept.add.basis
      rosterNotices = [back]
    } else if (kept.assign) {
      assignTarget = { roleId: kept.assign.roleId, roleName: kept.assign.roleName }
      assignUserId = kept.assign.userId
      assignStart = kept.assign.start
      assignEnd = kept.assign.end
      assignError = back
    } else if (kept.recall) {
      recallTarget = { roleId: kept.recall.roleId, roleName: kept.recall.roleName, holderName: kept.recall.holderName }
      recallReason = kept.recall.reason
      recallError = back
    } else if (kept.remove) {
      removeTarget = kept.remove
      rosterNotices = [back]
    } else if (kept.deleteUnit) {
      deleteDialogOpen = true
      rosterNotices = [back]
    } else if (kept.groupRole !== undefined) {
      groupChoice = kept.groupRole
      rosterNotices = [back]
    } else if (kept.edit) {
      editing = { initial: kept.edit, back: true }
      rosterNotices = [back]
    }
  })

  // Build a combined roster: one row per role (with holder or vacant) + members without a role
  const rosterRows = $derived(() => {
    const assignedIds = new Set(
      roles
        .map((r) => r.currentAssignment?.user_keycloak_id)
        .filter((id): id is string => !!id)
    )

    const roleRows = roles.map((r) => ({
      type: 'role' as const,
      roleId: r.id,
      role: r.name,
      electionMethod: r.election_method,
      memberId: r.currentAssignment?.user_keycloak_id ?? null,
      displayName: r.currentAssignment?.displayName ?? null,
      endDate: r.currentAssignment?.end_date ?? null,
      status: r.currentAssignment?.status ?? null,
      tenureId: r.currentAssignment?.id ?? null,
      graceDays: r.grace_period_days,
      vacant: !r.currentAssignment,
    }))

    const memberOnlyRows = members
      .filter((m) => !assignedIds.has(m.user_keycloak_id))
      .map((m) => ({
        type: 'member' as const,
        roleId: null,
        role: null,
        electionMethod: null,
        memberId: m.user_keycloak_id,
        displayName: m.displayName,
        endDate: null,
        status: null,
        tenureId: null,
        graceDays: 0,
        vacant: false,
      }))

    return [...roleRows, ...memberOnlyRows]
  })

  // Why there is no "Amt zuweisen" on the page: no office exists, or every office is taken.
  const officeAssignHint = $derived.by(() => {
    if (roles.length === 0) {
      return $t('members.noOfficesDefinedSo', { name: data.committee.name, kindLabel })
    }
    if (roles.every((r) => r.currentAssignment)) {
      return $t('members.allOfficesFilledOffice')
    }
    return ''
  })
</script>

<PageTitle title={data.committee.name} />

<div class="w-full">
  <!-- Header -->
  <div class="mb-5 flex flex-wrap items-start justify-between gap-4">
    <div class="min-w-0 flex-1 basis-60">
      <h1 class="text-xl font-semibold">{data.committee.name}</h1>
      {#if data.committee.description}
        <p class="text-sm text-ink-muted mt-1">{data.committee.description}</p>
      {/if}
      <p class="mt-1 text-sm text-ink-muted" lang={$lang} data-testid="committee-visibility">
        <span class="font-medium">{open ? $t('members.visibility.public') : $t('members.visibility.closed')}:</span>
        {open ? $t('members.visibility.public.line') : $t('members.visibility.closed.line')}
      </p>
    </div>
    {#if canEditUnit || canEditStructure}
      <div class="flex shrink-0 flex-wrap items-center gap-2">
        {#if canEditStructure && data.folder}
          <button
            type="button"
            onclick={() => (folderAsk = true)}
            disabled={folderBusy}
            class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2 disabled:opacity-50 max-sm:min-h-[var(--touch-target-min)] max-sm:min-w-[var(--touch-target-min)] {touch}"
            lang={$lang}
          >
            {$t('members.admin.committee.folder.create')}
          </button>
        {/if}
        {#if canEditStructure}
          <button
            type="button"
            onclick={() => (editing = {})}
            class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2 max-sm:min-h-[var(--touch-target-min)] max-sm:min-w-[var(--touch-target-min)] {touch}"
            lang={$lang}
          >
            {$t('members.admin.committee.edit.open', { kindLabel })}
          </button>
        {/if}
        {#if canEditUnit}
          <button
            type="button"
            onclick={() => (deleteDialogOpen = true)}
            disabled={deleting}
            class="rounded-md border border-rust/40 px-3 py-1.5 text-xs font-medium text-rust hover:bg-rust-soft disabled:opacity-50 {touch}"
            title={$t('members.deleteOnlyPossibleWhen', { kindLabel })}
          >
            {deleting ? $t('members.deleting') : $t('members.delete2', { kindLabel })}
          </button>
        {/if}
      </div>
    {/if}
  </div>

  {#if data.isAdmin && data.resources.length > 0}
    <div class="no-print mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-border p-3">
      <span class="text-xs font-semibold uppercase text-ink-muted">{$t('members.provisioning')}</span>
      {#each data.resources as r (r.subsystem)}
        <span class="rounded px-2 py-0.5 text-xs font-medium
          {r.status === 'ok' ? 'bg-green-500/15 text-green-600'
           : r.status === 'failed' ? 'bg-rust-soft text-rust-ink'
           : 'bg-amber-500/15 text-amber-600'}"
          title={r.last_error ?? ''}>
          {r.subsystem}: {r.status}
        </span>
      {/each}
      {#if hasFailed && canEditUnit}
        <button type="button" onclick={retryProvision} disabled={retrying} lang={retrying ? 'de' : $lang}
          class="ml-auto rounded-md border px-3 py-1 text-xs font-medium hover:bg-surface-2 disabled:opacity-50 {touch}">
          {retrying ? $t('members.running') : $t('governance.provision.retry')}
        </button>
      {/if}
    </div>
  {/if}

  {#if deleteError}
    <p class="mb-4 text-sm text-rust">{deleteError}</p>
  {/if}
  {#if removeError}
    <p class="mb-4 text-sm text-rust">{removeError}</p>
  {/if}
  {#if assignNotice}
    <p class="mb-4 text-sm text-rust" role="status">{assignNotice}</p>
  {/if}
  {#each rosterNotices as notice (notice)}
    <p class="mb-4 text-sm text-ink-muted" role="status">{notice}</p>
  {/each}
  {#if renamedHere !== null && hasRoom}
    <p class="mb-4 text-sm text-ink-muted" role="status" lang={$lang}>
      {$t('members.admin.committee.edit.room_keeps_name')}
      <!-- room management admits the council admin only -->
      {#if data.isAdmin}
        <a href="/messages/manage" class="inline-flex min-h-[var(--touch-target-min)] items-center text-accent hover:underline">{$t('members.admin.committee.edit.room_manage')}</a>
      {/if}
    </p>
  {/if}
  {#if folderNote !== null}
    <p class="mb-4 text-sm text-ink-muted" role="status" lang={$lang}>
      {folderNote === 'never' ? $t('members.admin.committee.edit.folder_never') : $t('members.admin.committee.edit.folder_later')}
    </p>
  {/if}

  {#if folderSaid !== null}
    <p class="mb-4 text-sm {folderSaid.failed ? 'text-rust' : 'text-ink-muted'}" role="status" lang={$lang}>{folderSaid.text}</p>
  {:else if canEditStructure && data.folder === 'pending'}
    <p class="mb-4 text-sm text-ink-muted" lang={$lang}>{$t('members.admin.committee.folder.pending')}</p>
  {/if}

  {#if kernel && data.groupSetting}
    {#key groupChoice}
      <GroupMemberSetting
        unitId={data.committee.id}
        current={data.groupSetting.current}
        ownRoles={data.groupSetting.roles}
        initial={groupChoice}
        cameBack={groupChoice !== undefined}
        onSaved={groupSaved}
        onStepUp={(choice) => leaveForStepUp(keptName, { groupRole: choice }, `/members/committees/${data.committee.id}`, navigate)}
      />
    {/key}
  {/if}

  <!-- ── Roster header + add-member toggle ─────────────────────────────────── -->
  {#if canEditRoster}
    <div class="mb-3 flex items-center justify-between gap-3">
      <h2 class="text-sm font-semibold uppercase tracking-wide text-ink-muted">{$t('members.membersOffices')}</h2>
      <button
        type="button"
        onclick={() => { showAddMember = !showAddMember; if (!showAddMember) { memberSearch = ''; memberResults = []; clearMemberSearchReport(); clearStanding() } }}
        class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2 {touch}"
      >
        {showAddMember ? $t('members.close') : $t('members.addMember')}
      </button>
    </div>

    {#if showAddMember}
      <div class="mb-4 rounded-xl border border-border bg-surface-2/20 p-4 space-y-3">
        <div class="member-add-row flex gap-2">
          <input
            type="text"
            bind:value={memberSearch}
            placeholder={$t('members.searchNameEmail')}
            class="flex-1 rounded-md border border-border-strong bg-paper px-3 py-2 text-sm {kernel ? 'min-w-0 min-h-[var(--touch-target-min)] max-sm:text-base' : ''}"
            oninput={clearMemberSearchReport}
            onkeydown={(e) => e.key === 'Enter' && searchUsers()}
          />
          {#if !kernel}
            <select bind:value={newMemberType} lang={$lang} class="rounded-md border border-border-strong bg-paper px-2 py-2 text-sm">
              <option value="unelected">{$t('governance.member.type.unelected')}</option>
              <option value="elected">{$t('governance.member.type.elected')}</option>
              <option value="employee">{$t('governance.member.type.employee')}</option>
            </select>
          {/if}
          <button
            type="button"
            onclick={searchUsers}
            disabled={memberSearchLoading}
            class="rounded-md border border-border px-3 py-2 text-xs font-medium hover:bg-surface-2 disabled:opacity-50 {touch}"
          >
            {memberSearchLoading ? '…' : $t('members.search')}
          </button>
        </div>

        {#if kernel}
          <label class="flex flex-col gap-1 text-sm font-medium" for="add-standing" lang={$lang}>
            {$t('members.admin.committee.standing')}
            <select id="add-standing" class={FIELD} bind:value={standing}>
              <option value="">{$t('members.pleaseSelect')}</option>
              <option value="elected">{$t('members.admin.committee.standing.elected')}</option>
              <option value="voting">{$t('members.admin.committee.standing.voting')}</option>
              <option value="non_voting">{$t('members.admin.committee.standing.non_voting')}</option>
            </select>
          </label>
          {#if standing === 'elected' || standing === 'voting'}
            <BasisFields id="add-basis" bind:value={addBasis} rules={addBasisRules} />
          {/if}
          {#if standing === ''}
            <p class="text-sm text-ink-muted">{$t('members.admin.committee.choose_standing')}</p>
          {:else if standing === 'elected' && addBasis.kind === ''}
            <p class="text-sm text-ink-muted">{$t('members.admin.committee.elected_needs_basis')}</p>
          {/if}
        {/if}
        {#if memberAddError}
          <p class="text-xs text-rust">{memberAddError}</p>
        {/if}

        {#if memberResults.length > 0}
          <ul class="divide-y divide-border rounded-md border border-border bg-paper">
            {#each memberResults as r (r.id)}
              <li class="flex items-center justify-between gap-3 px-3 py-2">
                <div class="min-w-0">
                  <div class="text-sm font-medium truncate">{r.name}</div>
                  <div class="text-xs text-ink-muted truncate">{r.email || (kernel ? '' : r.id)}</div>
                </div>
                <button
                  type="button"
                  onclick={() => addMemberById(r.id)}
                  disabled={kernel && !standingReady}
                  class="rounded-md border border-accent/40 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/10 disabled:opacity-50 {kernel
                    ? 'min-h-[var(--touch-target-min)] min-w-[var(--touch-target-min)]'
                    : ''}"
                >
                  {$t('members.add')}
                </button>
              </li>
            {/each}
          </ul>
        {:else if memberSearchOutcome === 'empty'}
          <p class="text-xs text-ink-muted" role="status">{$t('members.pleaseEnterNameEmail')}</p>
        {:else if memberSearchOutcome === 'short'}
          <p class="text-sm text-ink-muted" role="status" lang={$lang}>{$t('members.admin.committee.search_min')}</p>
        {:else if memberSearchOutcome === 'all-members'}
          <p class="text-xs text-ink-muted" role="status">{$t('members.allMatchesAlreadyMembers')}</p>
        {:else if memberSearchOutcome === 'none'}
          <p class="text-xs text-ink-muted" role="status">{$t('members.noMatchingUsersFound')}</p>
        {/if}
        {#if memberSearchCapped}
          <p class="text-xs text-ink-muted" role="status">{$t('members.thereMayBeMore')}</p>
        {/if}
      </div>
    {/if}
  {/if}

  {#if kernel && canEditRoster && held.length > 0}
    <div class="mb-3 flex justify-end" lang={$lang}>
      <button
        type="button"
        class="min-h-[var(--touch-target-min)] rounded-md border border-border px-3 text-sm font-medium hover:bg-surface-2"
        onclick={() => (bulk = { preselected: [] })}
      >
        {$t('members.admin.detail.bulk.open')}
      </button>
    </div>
  {/if}

  <!-- ── Roster table (members + roles merged) ─────────────────────────────── -->
  <div class="rounded-xl border border-border overflow-hidden mb-6">
    <table class="table-cards w-full text-sm">
      <thead>
        <tr class="border-b border-border bg-surface-2/40">
          <th class="px-4 py-2.5 text-left font-medium text-ink-muted" lang={$lang}>{$t('members.col.name')}</th>
          <th class="px-4 py-2.5 text-left font-medium text-ink-muted" lang={$lang}>{$t('members.col.role')}</th>
          {#if kernel}
            <th class="px-4 py-2.5 text-left font-medium text-ink-muted" lang={$lang}>{$t('members.admin.committee.col_voting')}</th>
          {/if}
          <th class="px-4 py-2.5 text-left font-medium text-ink-muted" lang={$lang}>{$t('members.col.until')}</th>
          {#if canEditRoster}
            <th class="no-print px-4 py-2.5 text-right font-medium text-ink-muted" lang={$lang}>{$t('members.col.actions')}</th>
          {/if}
        </tr>
      </thead>
      <tbody>
        {#each rosterRows() as row, i (i)}
          <tr class="border-b border-border last:border-0 {row.vacant ? 'opacity-50' : ''}">
            <!-- Name -->
            <td class="px-4 py-3" data-label={$t('members.col.name')}>
              {#if row.vacant}
                <span class="italic text-ink-muted" lang={$lang}>{$t('members.role.vacant')}</span>
              {:else}
                <span class="font-medium">{row.displayName}</span>
              {/if}
            </td>

            <!-- Role -->
            <td class="px-4 py-3 text-ink-muted" data-label={$t('members.col.role')}>
              {#if row.role}
                <span class="inline-flex items-center gap-1.5">
                  {row.role}
                  {#if kernel && row.tenureId}
                    <TermBadge
                      plannedEndOn={row.endDate}
                      graceDays={row.graceDays}
                      name={row.role}
                      onEndNow={canEditRoster ? () => (bulk = { preselected: [row.tenureId!] }) : undefined}
                    />
                  {:else if row.status === 'grace'}
                    <span class="text-amber-500 text-xs" lang={$lang}>{$t('members.role.grace')}</span>
                  {/if}
                  {#if kernel && data.rights?.editRoles && row.roleId}
                    <a
                      href="/members/offices/{encodeURIComponent(row.roleId)}?unit={encodeURIComponent(data.committee.id)}"
                      class="no-print inline-flex min-h-[var(--touch-target-min)] min-w-[var(--touch-target-min)] items-center text-xs text-accent underline"
                      aria-label={$t('members.admin.committee.rights_of', { office: row.role })}
                      lang={$lang}>{$t('members.admin.committee.rights')}</a>
                  {/if}
                </span>
              {:else}
                <span class="text-ink-muted/50">—</span>
              {/if}
            </td>

            {#if kernel}
              <td class="px-4 py-3 text-ink-muted" data-label={$t('members.admin.committee.col_voting')} lang={$lang}>
                {#if row.memberId && votingOf.has(row.memberId)}
                  <span class="inline-flex items-center gap-1">
                    <Icon name={votingOf.get(row.memberId) ? 'check' : 'x'} size={12} aria-hidden="true" />
                    {votingOf.get(row.memberId) ? $t('members.admin.committee.votes') : $t('members.admin.committee.no_vote')}
                  </span>
                {:else}
                  <span class="text-ink-muted/50">—</span>
                {/if}
              </td>
            {/if}
            <!-- Until -->
            <td class="px-4 py-3 text-ink-muted" data-label={$t('members.col.until')}>
              {#if row.endDate}
                {new Date(row.endDate).toLocaleDateString(currentIntlTag(), { day: '2-digit', month: '2-digit', year: 'numeric' })}
              {:else}
                <span class="text-ink-muted/50">—</span>
              {/if}
            </td>

            <!-- Actions -->
            {#if canEditRoster}
              <td class="no-print px-4 py-3 text-right" data-label={$t('members.col.actions')}>
                {#if row.vacant && row.roleId}
                  <button
                    class="text-xs text-accent hover:underline disabled:opacity-50 {touch}"
                    disabled={members.length === 0}
                    title={members.length === 0 ? $t('members.addMemberFirst') : ''}
                    onclick={() => openAssign(row.roleId!, row.role!)}
                  >{$t('members.assignOffice')}</button>
                {:else if !row.vacant && row.memberId}
                  {#if row.roleId}
                    <button
                      class="mr-3 text-xs text-rust hover:underline {touch}"
                      onclick={() => openRecall(row.roleId!, row.role!, row.displayName ?? '')}
                    >{$t('members.removeFromOffice')}</button>
                  {/if}
                  <button
                    class="text-xs text-rust hover:underline disabled:opacity-50 {touch}"
                    disabled={removingId === row.memberId}
                    lang={$lang}
                    aria-label={`${$t('members.action.remove')}: ${row.displayName ?? ''}`}
                    onclick={() => (removeTarget = { id: row.memberId!, name: row.displayName ?? '' })}
                  >{removingId === row.memberId ? '…' : $t('members.action.remove')}</button>
                {/if}
              </td>
            {/if}
          </tr>
        {/each}

        {#if rosterRows().length === 0}
          <tr>
            <td colspan={kernel ? 5 : 4} class="px-4 py-6 text-center text-sm text-ink-muted" lang={$lang}>
              {$t('members.empty.members')}
            </td>
          </tr>
        {/if}
      </tbody>
    </table>
  </div>

  <!-- "Amt zuweisen" sits on a vacant office row only. When there is no vacant office the member rows
       show nothing but "Entfernen", so an admin (IT admins included: it-admin contains council-admin)
       is told which of the two cases this is instead of finding the action missing. -->
  {#if canEditRoster && officeAssignHint}
    <p class="mb-6 -mt-3 text-xs text-ink-muted" data-testid="office-assign-hint">{officeAssignHint}</p>
  {/if}

  <!-- ── Protocol + Resolution quick links ────────────────────────────────── -->
  <div class="no-print flex gap-2 mb-6">
    <a
      href="/members/committees/{data.committee.id}/protokolle"
      class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-surface-2 {touch}"
    >
      {$t('members.minutes2')}
    </a>
    <a
      href="/members/committees/{data.committee.id}/beschluesse"
      class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-surface-2 {touch}"
    >
      {$t('members.resolutions')}
    </a>
  </div>

  <!-- ── History ────────────────────────────────────────────────────────────── -->
  {#if data.history.length > 0}
    <div class="space-y-2">
      <h2 class="text-sm font-semibold uppercase tracking-wide text-ink-muted mb-2" lang={$lang}>{$t('members.tab.history')}</h2>
      {#each data.history as entry (entry.id)}
        <div class="p-3 border border-border rounded-md text-xs flex gap-4">
          <span class="text-ink-muted shrink-0">
            {new Date(entry.created_at).toLocaleDateString(currentIntlTag())}
          </span>
          <span>{entry.user_keycloak_id}</span>
          {#if entry.ended_reason}
            <span class="text-ink-muted capitalize ml-auto">{entry.ended_reason}</span>
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if editing}
    <EditCommitteeDialog
      unitId={data.committee.id}
      {kindLabel}
      currentName={data.committee.name}
      currentParentId={data.committee.parent_id}
      currentVisibility={open ? 'all_members' : 'committee_only'}
      publishedMinutes={data.publishedMinutes}
      parents={data.moveParents}
      {hasRoom}
      initial={editing.initial}
      cameBack={editing.back ?? false}
      onClose={() => (editing = null)}
      onSaved={committeeSaved}
      onStepUp={(input) => leaveForStepUp(keptName, { edit: input }, `/members/committees/${data.committee.id}`, navigate)}
    />
  {/if}

  {#if bulk}
    <BulkEndDialog
      holders={held}
      preselected={bulk.preselected}
      initial={bulk.initial}
      cameBack={bulk.back ?? false}
      onClose={() => (bulk = null)}
      onDone={bulkEnded}
      onStepUp={(input, via) => leaveForStepUp(keptName, { bulk: input }, `/members/committees/${data.committee.id}`, navigate, via)}
    />
  {/if}

  <!-- ── Remove-member confirmation ───────────────────────────────────────── -->
  <Dialog open={removeTarget !== null} onClose={() => (removeTarget = null)}>
    <DialogHeader>
      <DialogTitle class="text-rust">{$t('members.removeMember')}</DialogTitle>
    </DialogHeader>
    {#if removeTarget}
      <p class="mt-2 text-sm text-ink-muted">
        <strong>{removeTarget.name}</strong> {$t('members.removedFromTherebyLoses', { name: data.committee.name })}
      </p>
      <div class="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onclick={() => (removeTarget = null)}
          class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2 {touch}"
        >
          {$t('members.new.cancel')}
        </button>
        <button
          type="button"
          onclick={() => {
            const id = removeTarget?.id
            removeTarget = null
            if (id) void removeMember(id)
          }}
          class="rounded-md border border-rust/40 px-3 py-1.5 text-xs font-medium text-rust hover:bg-rust-soft {touch}"
        >
          {$t('members.action.remove')}
        </button>
      </div>
    {/if}
  </Dialog>

  <!-- ── Files folder confirmation ───────────────────────────────────────── -->
  <Dialog open={folderAsk} onClose={() => (folderAsk = false)} lang={$lang}>
    <DialogHeader>
      <DialogTitle>{$t('members.admin.committee.folder.title')}</DialogTitle>
    </DialogHeader>
    <p class="mt-2 text-sm text-ink-muted">{$t('members.admin.committee.folder.confirm', { name: data.committee.name })}</p>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        onclick={() => (folderAsk = false)}
        class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2 {touch}"
      >
        {$t('members.new.cancel')}
      </button>
      <button
        type="button"
        onclick={createFolder}
        class="rounded-md border border-accent/40 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/10 {touch}"
      >
        {$t('members.admin.committee.folder.confirm_button')}
      </button>
    </div>
  </Dialog>

  <!-- ── Delete-unit confirmation ─────────────────────────────────────────── -->
  <Dialog open={deleteDialogOpen} onClose={() => (deleteDialogOpen = false)}>
    <DialogHeader>
      <DialogTitle class="text-rust">{$t('members.delete', { kindLabel })}</DialogTitle>
    </DialogHeader>
    <p class="mt-2 text-sm text-ink-muted">
      {$t('members.willBeDeletedMember', { kindLabel, name: data.committee.name })}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        onclick={() => (deleteDialogOpen = false)}
        class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2 {touch}"
      >
        {$t('members.new.cancel')}
      </button>
      <button
        type="button"
        onclick={deleteCommittee}
        class="rounded-md border border-rust/40 px-3 py-1.5 text-xs font-medium text-rust hover:bg-rust-soft {touch}"
      >
        {$t('protocols.deletePermanently')}
      </button>
    </div>
  </Dialog>

  <!-- ── Recall confirmation dialog (required reason) ─────────────────────── -->
  <Dialog open={recallTarget !== null} onClose={() => { if (!recalling) recallTarget = null }}>
    <DialogHeader>
      <DialogTitle class="text-rust">{$t('members.removeOfficeHolder')}</DialogTitle>
    </DialogHeader>
    {#if recallTarget}
      <p class="mt-2 text-sm text-ink-muted">
        {$t('members.should')} <strong>{recallTarget.holderName}</strong> {$t('members.reallyBeRemovedFrom', { roleName: recallTarget.roleName })}
      </p>
      <div class="mt-3 space-y-1">
        <label for="recall-reason" class="text-sm font-medium">{$t('members.reasonRequired')}</label>
        <textarea
          id="recall-reason"
          bind:value={recallReason}
          rows="3"
          placeholder={$t('members.reasonRemoval')}
          class="w-full rounded-md border border-border-strong bg-paper px-3 py-2 {fieldSize}"
        ></textarea>
      </div>
      {#if recallError}
        <p class="mt-2 text-sm text-rust" role="alert">{recallError}</p>
      {/if}
      <div class="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onclick={() => (recallTarget = null)}
          disabled={recalling}
          class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2 disabled:opacity-50 {touch}"
        >
          {$t('members.new.cancel')}
        </button>
        <button
          type="button"
          onclick={confirmRecall}
          disabled={recalling || !recallReason.trim()}
          class="rounded-md border border-rust/40 px-3 py-1.5 text-xs font-medium text-rust hover:bg-rust-soft disabled:opacity-50 {touch}"
        >
          {recalling ? $t('members.removingFromOffice') : $t('members.removeFromOffice')}
        </button>
      </div>
    {/if}
  </Dialog>

  <!-- ── Assign dialog (member + term) ───────────────────────────────────── -->
  <Dialog open={assignTarget !== null} onClose={() => { if (!assigning) assignTarget = null }}>
    <DialogHeader>
      <DialogTitle>{$t('members.assignOffice')}</DialogTitle>
    </DialogHeader>
    {#if assignTarget}
      <p class="mt-2 text-sm text-ink-muted">{$t('members.whoShouldTakeOver', { roleName: assignTarget.roleName })}</p>
      <div class="mt-3 space-y-3">
        <div class="space-y-1">
          <label for="assign-member" class="text-sm font-medium">{$t('error.role.member')}</label>
          <select id="assign-member" bind:value={assignUserId} class="w-full rounded-md border border-border-strong bg-paper px-3 py-2 {fieldSize}">
            <option value="">{$t('members.selectMember')}</option>
            {#each assignCandidates as m (m.user_keycloak_id)}
              <option value={m.user_keycloak_id}>{m.displayName}</option>
            {/each}
          </select>
          {#if assignElectedOnly}
            <p class="text-sm text-ink-muted" lang={$lang}>{$t('members.admin.committee.elected_only')}</p>
          {/if}
        </div>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div class="space-y-1">
            <label for="assign-start" class="text-sm font-medium">{$t('members.termFrom')}</label>
            <DateTimeFieldDe id="assign-start" label={$t('members.startTerm')} class={dateSize} dateOnly bind:value={assignStart} />
          </div>
          <div class="space-y-1">
            <label for="assign-end" class="text-sm font-medium">{$t('members.termUntil')}</label>
            <DateTimeFieldDe id="assign-end" label={$t('members.endTerm')} class={dateSize} dateOnly bind:value={assignEnd} />
          </div>
        </div>
      </div>
      {#if assignError}
        <p class="mt-2 text-sm text-rust" role="alert">{assignError}</p>
      {/if}
      <div class="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onclick={() => (assignTarget = null)}
          disabled={assigning}
          class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2 disabled:opacity-50 {touch}"
        >
          {$t('members.new.cancel')}
        </button>
        <button
          type="button"
          onclick={confirmAssign}
          disabled={assigning || !assignUserId || !assignTermValid}
          class="rounded-md border border-accent/40 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/10 disabled:opacity-50 {touch}"
        >
          {assigning ? $t('members.assigning') : $t('members.assign')}
        </button>
      </div>
    {/if}
  </Dialog>
</div>

<style>
  /* The natural width of the search field depends on the fonts of the machine that draws it: the field gives way, so
     that in one line the select and the button stay inside the row. */
  .member-add-row input { min-width: 0; }

  /* With a coarse pointer the search field and the type select have the larger touch text (app.css, #219), and a phone
     or a window zoomed as narrow has little room: the row wraps instead of pushing the button out of the panel, and
     the search field keeps a usable width. */
  @media (pointer: coarse), (max-width: 439.98px) {
    .member-add-row { flex-wrap: wrap; }
    .member-add-row input { flex-basis: 12em; }
  }
</style>
