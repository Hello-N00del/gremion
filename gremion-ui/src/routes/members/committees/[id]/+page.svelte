<script lang="ts">
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { invalidateAll, goto } from '$app/navigation'
  import { lang, t } from '$lib/i18n'
  import { Dialog, DialogHeader, DialogTitle } from '$lib/components/ui/dialog'
  import { DateTimeFieldDe } from '$lib/components/ui/date-field'
  import { buildRevokeRequest } from '$lib/governance/recall-action'
  import { unitKindLabel } from '$lib/governance/unit-kind-label'

  let { data }: { data: PageData } = $props()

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
  // The search finds any part of a name or an e-mail address, from one character on (GET /api/users).
  const MEMBER_SEARCH_MAX = 10
  // What the last finished search came to. The panel reports on a search only once it ran for the term
  // in the field: 'empty' = nothing was typed, 'none' = nobody matches, 'all-members' = everyone who
  // matches belongs to this committee already. Editing the term takes the report away.
  let memberSearchOutcome = $state<'' | 'empty' | 'none' | 'all-members'>('')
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
    const controller = new AbortController()
    memberSearchAbort = controller
    memberSearchLoading = true
    try {
      const res = await fetch(`/api/users?search=${encodeURIComponent(term)}&slim=true&max=${MEMBER_SEARCH_MAX}`, { signal: controller.signal })
      if (mine !== memberSearchSeq) return
      if (!res.ok) { memberAddError = `Suche fehlgeschlagen (${res.status})`; return }
      const body = await res.json()
      // A newer search started while the answer was on its way, or the term was edited: it is not an
      // answer to what the field shows.
      if (mine !== memberSearchSeq || memberSearch.trim() !== term) return
      const hits: Array<{ id: string; email?: string; firstName?: string; lastName?: string; username?: string }> = body.data ?? []
      const existingIds = new Set(members.map((m) => m.user_keycloak_id))
      memberResults = hits
        .filter((u) => !existingIds.has(u.id))
        .map((u) => ({
          id: u.id,
          email: u.email ?? '',
          name: [u.firstName, u.lastName].filter(Boolean).join(' ') || u.username || u.email || u.id,
        }))
      memberSearchCapped = hits.length >= MEMBER_SEARCH_MAX
      memberSearchOutcome = memberResults.length > 0 ? '' : hits.length > 0 ? 'all-members' : 'none'
    } catch (err) {
      // A search that a newer one replaced is no failure. Anything else (network down, an answer that
      // is not JSON) is shown, without echoing the term, and logged.
      if (mine !== memberSearchSeq) return
      memberAddError = 'Suche fehlgeschlagen'
      console.warn('[committee-members] member search failed:', err instanceof Error ? err.message : 'unknown error')
    } finally {
      if (mine === memberSearchSeq) {
        memberSearchLoading = false
        memberSearchAbort = null
      }
    }
  }

  async function addMemberById(userKeycloakId: string) {
    memberAddError = ''
    const res = await fetch(`/api/governance/committees/${data.committee.id}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userKeycloakId, membershipType: newMemberType, termStart: null, termEnd: null }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      memberAddError = body?.error ?? `Fehler ${res.status}`
      return
    }
    // F1-FIX-10-K / K2#7: a 207 means the member row exists but provisioning
    // failed in some service; show that instead of a silent success.
    const result = await res.json().catch(() => ({}))
    if (result?.success === false) {
      memberAddError = result.error ?? 'Bereitstellung nicht vollständig.'
    }
    // The member row exists (201, or 207 with a provisioning problem): list it now.
    const added = memberResults.find((u) => u.id === userKeycloakId)
    if (!members.some((m) => m.user_keycloak_id === userKeycloakId)) {
      members = [...members, {
        id: `new-${userKeycloakId}`,
        org_unit_id: data.committee.id,
        user_keycloak_id: userKeycloakId,
        membership_type: newMemberType,
        term_start: null,
        term_end: null,
        voting: true,
        joined_at: new Date(),
        displayName: added?.name ?? userKeycloakId,
      }]
    }
    memberResults = memberResults.filter((u) => u.id !== userKeycloakId)
    memberSearch = ''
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

  async function removeMember(memberId: string) {
    if (removingId) return
    removingId = memberId
    removeError = ''
    try {
      const res = await fetch(`/api/governance/committees/${data.committee.id}/members/${memberId}`, { method: 'DELETE' })
      const body = await res.json().catch(() => ({}))
      if (res.ok) {
        // K2#7: 207 + success:false = removed, but provisioning failed somewhere.
        if (body?.success === false) removeError = body.error ?? 'Bereitstellung nicht vollständig.'
        members = members.filter((m) => m.user_keycloak_id !== memberId)
        await invalidateAll()
      } else {
        removeError = body?.error ?? `Mitglied konnte nicht entfernt werden (${res.status})`
      }
    } catch {
      removeError = 'Verbindungsfehler. Bitte erneut versuchen.'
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
        if (body?.groupsReconciled === false) {
          // The recall is recorded; only the module-group cleanup failed.
          alert('Abberufung gespeichert, aber die Gruppenrechte des Mitglieds konnten nicht angepasst werden. Bitte die Gruppen in Keycloak prüfen.')
        }
        await invalidateAll()
      } else {
        const body = await res.json().catch(() => ({}))
        recallError = body?.error ?? `Abberufung fehlgeschlagen (${res.status})`
      }
    } catch {
      recallError = 'Verbindungsfehler. Bitte erneut versuchen.'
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
        assignError = body?.error ?? `Zuweisung fehlgeschlagen (${res.status})`
        return
      }
      const holder = members.find((m) => m.user_keycloak_id === userId)
      roles = roles.map((r) =>
        r.id === target.roleId
          ? { ...r, currentAssignment: { ...body.data, displayName: holder?.displayName ?? userId } }
          : r
      )
      assignTarget = null
      assignNotice = body.groupsReconciled === false
        ? 'Amt zugewiesen, aber die Gruppenrechte konnten nicht angepasst werden. Bitte die Gruppen in Keycloak prüfen.'
        : ''
      await invalidateAll()
    } catch {
      assignError = 'Verbindungsfehler. Bitte erneut versuchen.'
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
        deleteError = body?.error ?? `Teilfehler beim Löschen (207)`
        return
      }
      if (res.ok) {
        await goto('/members')
        return
      }
      const body = await res.json().catch(() => ({}))
      deleteError = body?.error ?? `Löschen fehlgeschlagen (${res.status})`
    } catch {
      deleteError = 'Verbindungsfehler. Bitte erneut versuchen.'
    } finally {
      deleting = false
    }
  }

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
        vacant: false,
      }))

    return [...roleRows, ...memberOnlyRows]
  })

  // Why there is no "Amt zuweisen" on the page: no office exists, or every office is taken.
  const officeAssignHint = $derived.by(() => {
    if (roles.length === 0) {
      return `Für „${data.committee.name}“ (${kindLabel}) sind keine Ämter angelegt, deshalb gibt es kein „Amt zuweisen“. Ämter lassen sich auf dieser Seite nicht anlegen.`
    }
    if (roles.every((r) => r.currentAssignment)) {
      return 'Alle Ämter sind besetzt. Ein Amt wird mit „Abberufen“ frei und lässt sich danach neu zuweisen.'
    }
    return ''
  })
</script>

<PageTitle title={data.committee.name} />

<div class="w-full">
  <!-- Header -->
  <div class="mb-5 flex items-start justify-between gap-4">
    <div>
      <h1 class="text-xl font-semibold">{data.committee.name}</h1>
      {#if data.committee.description}
        <p class="text-sm text-ink-muted mt-1">{data.committee.description}</p>
      {/if}
    </div>
    {#if data.isAdmin}
      <div class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onclick={() => (deleteDialogOpen = true)}
          disabled={deleting}
          class="rounded-md border border-rust/40 px-3 py-1.5 text-xs font-medium text-rust hover:bg-rust-soft disabled:opacity-50"
          title={`${kindLabel} löschen (nur möglich, wenn nichts mehr daran hängt: Mitglieder, Untergruppen, Wahlen, Protokolle, Beschlüsse, Fraktionen, laufende Ämter, Boards, Termine, Finanzdaten)`}
        >
          {deleting ? 'Löscht…' : `${kindLabel} löschen`}
        </button>
      </div>
    {/if}
  </div>

  {#if data.isAdmin && data.resources.length > 0}
    <div class="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-border p-3">
      <span class="text-xs font-semibold uppercase text-ink-muted">Provisionierung</span>
      {#each data.resources as r (r.subsystem)}
        <span class="rounded px-2 py-0.5 text-xs font-medium
          {r.status === 'ok' ? 'bg-green-500/15 text-green-600'
           : r.status === 'failed' ? 'bg-rust-soft text-rust-ink'
           : 'bg-amber-500/15 text-amber-600'}"
          title={r.last_error ?? ''}>
          {r.subsystem}: {r.status}
        </span>
      {/each}
      {#if hasFailed}
        <button type="button" onclick={retryProvision} disabled={retrying} lang={retrying ? 'de' : $lang}
          class="ml-auto rounded-md border px-3 py-1 text-xs font-medium hover:bg-surface-2 disabled:opacity-50">
          {retrying ? 'Läuft…' : $t('governance.provision.retry')}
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

  <!-- ── Roster header + add-member toggle ─────────────────────────────────── -->
  {#if data.isAdmin}
    <div class="mb-3 flex items-center justify-between gap-3">
      <h2 class="text-sm font-semibold uppercase tracking-wide text-ink-muted">Mitglieder & Ämter</h2>
      <button
        type="button"
        onclick={() => { showAddMember = !showAddMember; if (!showAddMember) { memberSearch = ''; memberResults = []; clearMemberSearchReport() } }}
        class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2"
      >
        {showAddMember ? '× Schließen' : '+ Mitglied hinzufügen'}
      </button>
    </div>

    {#if showAddMember}
      <div class="mb-4 rounded-xl border border-border bg-surface-2/20 p-4 space-y-3">
        <div class="flex gap-2">
          <input
            type="text"
            bind:value={memberSearch}
            placeholder="Name oder E-Mail suchen…"
            class="flex-1 rounded-md border border-border-strong bg-paper px-3 py-2 text-sm"
            oninput={clearMemberSearchReport}
            onkeydown={(e) => e.key === 'Enter' && searchUsers()}
          />
          <select bind:value={newMemberType} lang={$lang} class="rounded-md border border-border-strong bg-paper px-2 py-2 text-sm">
            <option value="unelected">{$t('governance.member.type.unelected')}</option>
            <option value="elected">{$t('governance.member.type.elected')}</option>
            <option value="employee">{$t('governance.member.type.employee')}</option>
          </select>
          <button
            type="button"
            onclick={searchUsers}
            disabled={memberSearchLoading}
            class="rounded-md border border-border px-3 py-2 text-xs font-medium hover:bg-surface-2 disabled:opacity-50"
          >
            {memberSearchLoading ? '…' : 'Suchen'}
          </button>
        </div>

        {#if memberAddError}
          <p class="text-xs text-rust">{memberAddError}</p>
        {/if}

        {#if memberResults.length > 0}
          <ul class="divide-y divide-border rounded-md border border-border bg-paper">
            {#each memberResults as r (r.id)}
              <li class="flex items-center justify-between gap-3 px-3 py-2">
                <div class="min-w-0">
                  <div class="text-sm font-medium truncate">{r.name}</div>
                  <div class="text-xs text-ink-muted truncate">{r.email || r.id}</div>
                </div>
                <button
                  type="button"
                  onclick={() => addMemberById(r.id)}
                  class="rounded-md border border-accent/40 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/10"
                >
                  + Hinzufügen
                </button>
              </li>
            {/each}
          </ul>
        {:else if memberSearchOutcome === 'empty'}
          <p class="text-xs text-ink-muted" role="status">Bitte einen Namen oder eine E-Mail-Adresse eingeben.</p>
        {:else if memberSearchOutcome === 'all-members'}
          <p class="text-xs text-ink-muted" role="status">Alle Treffer sind bereits Mitglied dieses Gremiums.</p>
        {:else if memberSearchOutcome === 'none'}
          <p class="text-xs text-ink-muted" role="status">Keine passenden Nutzer gefunden.</p>
        {/if}
        {#if memberSearchCapped}
          <p class="text-xs text-ink-muted" role="status">Es gibt möglicherweise weitere Treffer. Bitte die Suche eingrenzen.</p>
        {/if}
      </div>
    {/if}
  {/if}

  <!-- ── Roster table (members + roles merged) ─────────────────────────────── -->
  <div class="rounded-xl border border-border overflow-hidden mb-6">
    <table class="w-full text-sm">
      <thead>
        <tr class="border-b border-border bg-surface-2/40">
          <th class="px-4 py-2.5 text-left font-medium text-ink-muted" lang={$lang}>{$t('members.col.name')}</th>
          <th class="px-4 py-2.5 text-left font-medium text-ink-muted" lang={$lang}>{$t('members.col.role')}</th>
          <th class="px-4 py-2.5 text-left font-medium text-ink-muted hidden sm:table-cell" lang={$lang}>{$t('members.col.until')}</th>
          {#if data.isAdmin}
            <th class="px-4 py-2.5 text-right font-medium text-ink-muted" lang={$lang}>{$t('members.col.actions')}</th>
          {/if}
        </tr>
      </thead>
      <tbody>
        {#each rosterRows() as row, i (i)}
          <tr class="border-b border-border last:border-0 {row.vacant ? 'opacity-50' : ''}">
            <!-- Name -->
            <td class="px-4 py-3">
              {#if row.vacant}
                <span class="italic text-ink-muted" lang={$lang}>{$t('members.role.vacant')}</span>
              {:else}
                <span class="font-medium">{row.displayName}</span>
              {/if}
            </td>

            <!-- Role -->
            <td class="px-4 py-3 text-ink-muted">
              {#if row.role}
                <span class="inline-flex items-center gap-1.5">
                  {row.role}
                  {#if row.status === 'grace'}
                    <span class="text-amber-500 text-xs" lang={$lang}>{$t('members.role.grace')}</span>
                  {/if}
                </span>
              {:else}
                <span class="text-ink-muted/50">—</span>
              {/if}
            </td>

            <!-- Until -->
            <td class="px-4 py-3 text-ink-muted hidden sm:table-cell">
              {#if row.endDate}
                {new Date(row.endDate).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}
              {:else}
                <span class="text-ink-muted/50">—</span>
              {/if}
            </td>

            <!-- Actions -->
            {#if data.isAdmin}
              <td class="px-4 py-3 text-right">
                {#if row.vacant && row.roleId}
                  <button
                    class="text-xs text-accent hover:underline disabled:opacity-50"
                    disabled={members.length === 0}
                    title={members.length === 0 ? 'Zuerst ein Mitglied hinzufügen' : ''}
                    onclick={() => openAssign(row.roleId!, row.role!)}
                  >Amt zuweisen</button>
                {:else if !row.vacant && row.memberId}
                  {#if row.roleId}
                    <button
                      class="mr-3 text-xs text-rust hover:underline"
                      onclick={() => openRecall(row.roleId!, row.role!, row.displayName ?? '')}
                    >Abberufen</button>
                  {/if}
                  <button
                    class="text-xs text-rust hover:underline disabled:opacity-50"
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
            <td colspan="4" class="px-4 py-6 text-center text-sm text-ink-muted" lang={$lang}>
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
  {#if data.isAdmin && officeAssignHint}
    <p class="mb-6 -mt-3 text-xs text-ink-muted" data-testid="office-assign-hint">{officeAssignHint}</p>
  {/if}

  <!-- ── Protocol + Resolution quick links ────────────────────────────────── -->
  <div class="flex gap-2 mb-6">
    <a
      href="/members/committees/{data.committee.id}/protokolle"
      class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-surface-2"
    >
      📋 Protokolle
    </a>
    <a
      href="/members/committees/{data.committee.id}/beschluesse"
      class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-surface-2"
    >
      📜 Beschlüsse
    </a>
  </div>

  <!-- ── History ────────────────────────────────────────────────────────────── -->
  {#if data.history.length > 0}
    <div class="space-y-2">
      <h2 class="text-sm font-semibold uppercase tracking-wide text-ink-muted mb-2" lang={$lang}>{$t('members.tab.history')}</h2>
      {#each data.history as entry (entry.id)}
        <div class="p-3 border border-border rounded-md text-xs flex gap-4">
          <span class="text-ink-muted shrink-0">
            {new Date(entry.created_at).toLocaleDateString('de-DE')}
          </span>
          <span>{entry.user_keycloak_id}</span>
          {#if entry.ended_reason}
            <span class="text-ink-muted capitalize ml-auto">{entry.ended_reason}</span>
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  <!-- ── Remove-member confirmation ───────────────────────────────────────── -->
  <Dialog open={removeTarget !== null} onClose={() => (removeTarget = null)}>
    <DialogHeader>
      <DialogTitle class="text-rust">Mitglied entfernen?</DialogTitle>
    </DialogHeader>
    {#if removeTarget}
      <p class="mt-2 text-sm text-ink-muted">
        <strong>{removeTarget.name}</strong> wird aus „{data.committee.name}“ entfernt und verliert damit den Chatraum
        und den Ordner dieser Einheit.
      </p>
      <div class="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onclick={() => (removeTarget = null)}
          class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2"
        >
          Abbrechen
        </button>
        <button
          type="button"
          onclick={() => {
            const id = removeTarget?.id
            removeTarget = null
            if (id) void removeMember(id)
          }}
          class="rounded-md border border-rust/40 px-3 py-1.5 text-xs font-medium text-rust hover:bg-rust-soft"
        >
          Entfernen
        </button>
      </div>
    {/if}
  </Dialog>

  <!-- ── Delete-unit confirmation ─────────────────────────────────────────── -->
  <Dialog open={deleteDialogOpen} onClose={() => (deleteDialogOpen = false)}>
    <DialogHeader>
      <DialogTitle class="text-rust">{kindLabel} löschen?</DialogTitle>
    </DialogHeader>
    <p class="mt-2 text-sm text-ink-muted">
      {kindLabel} „{data.committee.name}“ wird gelöscht. Die Gruppe der Mitglieder, der gemeinsame Ordner und der
      Chatraum werden, soweit vorhanden, mit entfernt. Das lässt sich nicht rückgängig machen.
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        onclick={() => (deleteDialogOpen = false)}
        class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2"
      >
        Abbrechen
      </button>
      <button
        type="button"
        onclick={deleteCommittee}
        class="rounded-md border border-rust/40 px-3 py-1.5 text-xs font-medium text-rust hover:bg-rust-soft"
      >
        Endgültig löschen
      </button>
    </div>
  </Dialog>

  <!-- ── Recall confirmation dialog (required reason) ─────────────────────── -->
  <Dialog open={recallTarget !== null} onClose={() => { if (!recalling) recallTarget = null }}>
    <DialogHeader>
      <DialogTitle class="text-rust">Amtsträger abberufen?</DialogTitle>
    </DialogHeader>
    {#if recallTarget}
      <p class="mt-2 text-sm text-ink-muted">
        Soll <strong>{recallTarget.holderName}</strong> wirklich aus dem Amt „{recallTarget.roleName}“ abberufen werden?
      </p>
      <div class="mt-3 space-y-1">
        <label for="recall-reason" class="text-sm font-medium">Grund (erforderlich)</label>
        <textarea
          id="recall-reason"
          bind:value={recallReason}
          rows="3"
          placeholder="Grund der Abberufung…"
          class="w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-sm"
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
          class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2 disabled:opacity-50"
        >
          Abbrechen
        </button>
        <button
          type="button"
          onclick={confirmRecall}
          disabled={recalling || !recallReason.trim()}
          class="rounded-md border border-rust/40 px-3 py-1.5 text-xs font-medium text-rust hover:bg-rust-soft disabled:opacity-50"
        >
          {recalling ? 'Wird abberufen…' : 'Abberufen'}
        </button>
      </div>
    {/if}
  </Dialog>

  <!-- ── Assign dialog (member + term) ───────────────────────────────────── -->
  <Dialog open={assignTarget !== null} onClose={() => { if (!assigning) assignTarget = null }}>
    <DialogHeader>
      <DialogTitle>Amt zuweisen</DialogTitle>
    </DialogHeader>
    {#if assignTarget}
      <p class="mt-2 text-sm text-ink-muted">Wer soll das Amt „{assignTarget.roleName}“ übernehmen?</p>
      <div class="mt-3 space-y-3">
        <div class="space-y-1">
          <label for="assign-member" class="text-sm font-medium">Mitglied</label>
          <select id="assign-member" bind:value={assignUserId} class="w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-sm">
            <option value="">Mitglied wählen…</option>
            {#each members as m (m.user_keycloak_id)}
              <option value={m.user_keycloak_id}>{m.displayName}</option>
            {/each}
          </select>
        </div>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div class="space-y-1">
            <label for="assign-start" class="text-sm font-medium">Amtszeit von</label>
            <DateTimeFieldDe id="assign-start" label="Beginn der Amtszeit" dateOnly bind:value={assignStart} />
          </div>
          <div class="space-y-1">
            <label for="assign-end" class="text-sm font-medium">Amtszeit bis</label>
            <DateTimeFieldDe id="assign-end" label="Ende der Amtszeit" dateOnly bind:value={assignEnd} />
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
          class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2 disabled:opacity-50"
        >
          Abbrechen
        </button>
        <button
          type="button"
          onclick={confirmAssign}
          disabled={assigning || !assignUserId || !assignTermValid}
          class="rounded-md border border-accent/40 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/10 disabled:opacity-50"
        >
          {assigning ? 'Wird zugewiesen…' : 'Zuweisen'}
        </button>
      </div>
    {/if}
  </Dialog>
</div>
