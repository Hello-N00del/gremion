<script lang="ts">
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import type { ProtocolActionItem } from '$lib/server/protocols/protocol-db'
  import { resolutionPatchBody } from '$lib/governance/resolution-patch-body'
  import { isUntalliedResolution, UNTALLIED_RESOLUTION_CODE } from '$lib/governance/resolution-vote-state'

  interface ResolutionLike {
    id?: string
    sequence_nr: number
    global_nr?: string | null
    text: string
    votes_yes: number
    votes_no: number
    votes_abstain: number
    result: 'passed' | 'rejected' | 'withdrawn'
    required_majority: 'simple' | 'two_thirds' | 'absolute'
    adoption_mode?: 'tally' | 'acclamation'
  }
  import { hasRole, Role } from '$lib/auth'
  import { page } from '$app/stores'
  import { Button } from '$lib/components/ui/button'
  import Pill from '$lib/components/pills/Pill.svelte'
  import AttendanceSection from '$lib/components/protocols/AttendanceSection.svelte'
  import ResolutionRow from '$lib/components/protocols/ResolutionRow.svelte'
  import ActionItemRow from '$lib/components/protocols/ActionItemRow.svelte'
  import { checkResolutionAgainstAttendance, type AttendanceBasis } from '$lib/governance/resolution-plausibility'
  import { protocolBodyMode } from '$lib/governance/protocol-body-mode'
  import ProtocolBodyEditor from '$lib/components/protocols/ProtocolBodyEditor.svelte'
  import ProtokollgenehmigungPanel from '$lib/components/protocols/ProtokollgenehmigungPanel.svelte'

  let { data }: { data: PageData } = $props()

  const user = $derived($page.data.user)
  const isAdmin = $derived(user && hasRole(user.roles, Role.CouncilAdmin))
  const isEditable = $derived(data.protocol.status === 'draft')
  const bodyMode = $derived(protocolBodyMode({
    isEditable,
    isAdmin: Boolean(isAdmin),
    hasWopiToken: Boolean(data.wopiToken),
    hasDraftDocument: Boolean(data.protocol.hasDraftDocument),
  }))

  const STATUS_LABELS: Record<string, string> = {
    draft: 'Entwurf', submitted: 'Eingereicht', published: 'Veröffentlicht',
  }
  // Status → Pill tone (pill-icon contract): submitted/published carry the
  // mandated state glyph automatically; draft is neutral with an explicit one.
  const STATUS_TONES: Record<string, 'neutral' | 'warn' | 'success'> = {
    draft: 'neutral', submitted: 'warn', published: 'success',
  }

  let resolutions = $state<ResolutionLike[]>(data.resolutions)
  // Resolutions are edited in the draft. Two exceptions, both in a submitted protocol
  // that publish would refuse and whose attendance is frozen: a resolution nobody voted
  // on, and one whose stored decision does not fit the meeting (more votes than members
  // present, or a meeting that is not beschlussfähig). The admin must be able to enter
  // the count, withdraw the resolution or delete it. The resolution API accepts the edit
  // until the protocol is published.
  const canEditResolution = (r: ResolutionLike) =>
    Boolean(isAdmin) &&
    (isEditable ||
      (data.protocol.status === 'submitted' &&
        (isUntalliedResolution(r) || checkResolutionAgainstAttendance(r, liveAttendance) !== null)))
  // The attendance as the roster shows it NOW: AttendanceSection reports it after
  // every saved click, so a decision is judged against the live roster and not the
  // numbers of the page load (data.quorum). It starts as, and is reset to, the
  // server's quorum whenever the load data changes (another protocol).
  // svelte-ignore state_referenced_locally
  let liveAttendance = $state<AttendanceBasis>({ ...data.quorum })
  $effect.pre(() => {
    liveAttendance = { ...data.quorum }
  })
  let actionItems = $state<ProtocolActionItem[]>(data.actionItems)
  // (4) the real 422 body from a blocked publish, surfaced inline (not alert()).
  let publishError = $state<string | null>(null)
  // The refusal's machine-readable reason, when the server names one: the
  // attendance shortcut only helps against a missing quorum.
  let publishErrorCode = $state<string | null>(null)
  // The server's refusal of a submit (e.g. a resolution without a vote), inline.
  let submitError = $state<string | null>(null)

  // The message (and reason code) of a refused request. The SvelteKit error
  // helper serialises { message, code? }, the submit route answers { error };
  // any other body is shown as it is.
  async function refusalOf(res: Response): Promise<{ message: string; code: string | null }> {
    const raw = await res.text()
    try {
      const parsed = JSON.parse(raw)
      const message =
        typeof parsed?.message === 'string' ? parsed.message : typeof parsed?.error === 'string' ? parsed.error : raw
      return { message, code: typeof parsed?.code === 'string' ? parsed.code : null }
    } catch {
      return { message: raw, code: null }
    }
  }

  // "+ Beschluss hinzufügen" only opens an entry form (an unsaved draft row, no
  // id). Nothing is stored until the admin saves it with its text; Abbrechen
  // discards the draft, so no empty decision is ever left behind.
  let newResolution = $state<ResolutionLike | null>(null)
  let newResolutionError = $state<string | null>(null)

  function addResolution() {
    newResolutionError = null
    newResolution = {
      sequence_nr: resolutions.length + 1,
      global_nr: null,
      text: '',
      votes_yes: 0,
      votes_no: 0,
      votes_abstain: 0,
      result: 'rejected',
      required_majority: 'simple',
    }
  }

  // True while the create request is on its way: it cannot be repeated (two
  // POSTs would store two identical decisions) nor cancelled (it is stored
  // regardless of what the form shows).
  let creating = false

  function cancelNewResolution() {
    if (creating) return
    newResolution = null
    newResolutionError = null
  }

  // The server message of a refused write (SvelteKit serialises it as { message }).
  async function refusalMessage(res: Response, fallback: string): Promise<string> {
    try {
      const parsed = JSON.parse(await res.text())
      if (parsed && typeof parsed.message === 'string' && parsed.message) return parsed.message
    } catch {
      // non-JSON body — use the fallback
    }
    return fallback
  }

  async function createResolution(r: ResolutionLike): Promise<boolean> {
    if (creating) return false
    creating = true
    newResolutionError = null
    const failed = 'Beschluss konnte nicht hinzugefügt werden.'
    try {
      // INV-5: pick the decision rule up front (default simple) and let the SERVER
      // compute the result — the client never sends a free-hand `result`. The
      // form refuses a blank count, so the three numbers are stored as typed.
      const res = await fetch(`/api/protocols/${data.protocol.id}/resolutions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: r.text,
          votesYes: Number(r.votes_yes),
          votesNo: Number(r.votes_no),
          votesAbstain: Number(r.votes_abstain),
          requiredMajority: r.required_majority,
        }),
      })
      if (res.ok) {
        resolutions = [...resolutions, (await res.json()).resolution]
        newResolution = null
        return true
      }
      newResolutionError = await refusalMessage(res, failed)
    } catch {
      // network failure: keep the form (and the typed text) so it can be retried
      newResolutionError = failed
    } finally {
      creating = false
    }
    return false
  }

  async function saveResolution(r: ResolutionLike) {
    // INV-5: never the whole row — the route refuses a free-hand result (400).
    const res = await fetch(`/api/protocols/${data.protocol.id}/resolutions/${r.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(resolutionPatchBody(r)),
    })
    if (res.ok) {
      // (5) reflect the SERVER's authoritative row back into the list so a
      // 'withdrawn' save immediately shows 'Zurückgezogen' (and the recomputed
      // result replaces any stale display value) without a full reload.
      const saved = (await res.json()).resolution as ResolutionLike
      resolutions = resolutions.map((x) => (x.id === saved.id ? saved : x))
    } else {
      alert(await refusalMessage(res, 'Beschluss konnte nicht gespeichert werden.'))
    }
  }

  async function deleteResolution(id: string) {
    const res = await fetch(`/api/protocols/${data.protocol.id}/resolutions/${id}`, { method: 'DELETE' })
    if (res.ok) {
      resolutions = resolutions.filter((r) => r.id !== id)
    } else {
      alert('Beschluss konnte nicht gelöscht werden.')
    }
  }

  // A task as the entry form hands it over: the stored fields, without the ones only the server sets.
  type TaskInput = Pick<ProtocolActionItem, 'text' | 'completed'> &
    Partial<Pick<ProtocolActionItem, 'id' | 'due_date' | 'assignee_keycloak_id'>>

  // "+ Aufgabe hinzufügen" only opens an entry form (an unsaved row, no id).
  // Nothing is stored until the admin saves it with its title; Abbrechen discards
  // it, so no empty task is ever left behind.
  let newActionItem = $state<TaskInput | null>(null)
  let newActionItemError = $state<string | null>(null)
  // True while the create request is on its way: it cannot be repeated (two POSTs would store
  // two identical tasks) nor cancelled (it is stored regardless of what the form shows).
  let creatingActionItem = false

  // Everyone of the body may be made responsible, voting or not.
  const assignees = $derived([...data.attendance, ...data.advisoryAttendance])

  function addActionItem() {
    newActionItemError = null
    newActionItem = { text: '', completed: false }
  }

  function cancelNewActionItem() {
    if (creatingActionItem) return
    newActionItem = null
    newActionItemError = null
  }

  // The body a task is sent with: the route reads camelCase names. A new task leaves empty fields
  // unsent; a stored one sends them as null, which is how the route is told to clear them
  // (a field that is not sent stays as stored).
  function actionItemBody(i: TaskInput, clearEmpty: boolean) {
    const due = i.due_date || null
    const assignee = i.assignee_keycloak_id || null
    return {
      text: i.text,
      ...(due || clearEmpty ? { dueDate: due } : {}),
      ...(assignee || clearEmpty ? { assigneeKeycloakId: assignee } : {}),
    }
  }

  // Two-person publish: the record of who submitted and who approved, shown from submission on.
  const approval = $derived(data.approval)
  const stamp = (at: string | null | undefined) =>
    at ? new Date(at).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : ''
  const waitingForSecondPerson = $derived(data.protocol.status === 'submitted' && !approval.canApprove)


  async function createActionItem(i: TaskInput): Promise<boolean> {
    if (creatingActionItem) return false
    creatingActionItem = true
    newActionItemError = null
    const failed = 'Aufgabe konnte nicht hinzugefügt werden.'
    try {
      const res = await fetch(`/api/protocols/${data.protocol.id}/action-items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(actionItemBody(i, false)),
      })
      if (res.ok) {
        actionItems = [...actionItems, (await res.json()).actionItem]
        newActionItem = null
        return true
      }
      newActionItemError = await refusalMessage(res, failed)
    } catch {
      // network failure: keep the form (and the typed text) so it can be retried
      newActionItemError = failed
    } finally {
      creatingActionItem = false
    }
    return false
  }

  // A refusal belongs to the row it came from: kept per task id, so a message about one task
  // never shows in the form of another, and dropped when that row is cancelled.
  let actionItemErrors = $state<Record<string, string>>({})
  const setActionItemError = (id: string, message: string | null) => {
    const { [id]: _dropped, ...rest } = actionItemErrors
    actionItemErrors = message === null ? rest : { ...rest, [id]: message }
  }

  async function saveActionItem(i: TaskInput): Promise<boolean> {
    const rowId = i.id as string
    setActionItemError(rowId, null)
    const failed = 'Aufgabe konnte nicht gespeichert werden.'
    try {
      const res = await fetch(`/api/protocols/${data.protocol.id}/action-items/${i.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(actionItemBody(i, true)),
      })
      if (res.ok) {
        // Show what the server stored (title, date, assignee), not what the page held before.
        const saved = (await res.json()).actionItem as ProtocolActionItem
        actionItems = actionItems.map((x) => (x.id === saved.id ? saved : x))
        return true
      }
      setActionItemError(rowId, await refusalMessage(res, failed))
    } catch {
      setActionItemError(rowId, failed)
    }
    return false
  }

  async function submitForVote() {
    submitError = null
    const res = await fetch(`/api/protocols/${data.protocol.id}/submit`, { method: 'POST' })
    if (res.ok) {
      location.reload()
      return
    }
    submitError = (await refusalOf(res)).message || 'Einreichung zur Abstimmung fehlgeschlagen.'
  }

  // The attendance is the quorum input, so it is frozen from submission on. A locked roster says
  // why (and, while the viewer can take the submission back, how to change it).
  const attendanceLockedReason = $derived(
    data.protocol.status === 'submitted'
      ? approval.canWithdraw
        ? 'Nach dem Einreichen ist die Anwesenheit gesperrt. Zum Ändern die Einreichung zuerst zurückziehen.'
        : 'Nach dem Einreichen ist die Anwesenheit gesperrt.'
      : data.protocol.status === 'published'
        ? 'Veröffentlichte Protokolle lassen sich nicht mehr ändern.'
        : null,
  )

  // "Entwurf löschen" only asks; the draft is deleted after the second step (like the decisions).
  let confirmingDelete = $state(false)
  let deleting = false
  let deleteError = $state<string | null>(null)

  async function deleteDraft() {
    if (deleting) return
    deleting = true
    deleteError = null
    try {
      const res = await fetch(`/api/protocols/${data.protocol.id}`, { method: 'DELETE' })
      if (res.ok) {
        // the draft is gone: back to the list of the body
        location.assign(`/members/committees/${data.committeeId}/protokolle`)
        return
      }
      deleteError = (await refusalOf(res)).message || 'Entwurf konnte nicht gelöscht werden.'
    } catch {
      deleteError = 'Entwurf konnte nicht gelöscht werden.'
    } finally {
      deleting = false
    }
  }

  // "Zurückziehen" takes a submitted protocol back to a draft (the server clears the submitter).
  let withdrawError = $state<string | null>(null)
  let withdrawing = false

  async function withdrawSubmission() {
    if (withdrawing) return
    withdrawing = true
    withdrawError = null
    try {
      const res = await fetch(`/api/protocols/${data.protocol.id}/withdraw`, { method: 'POST' })
      if (res.ok) {
        location.reload()
        return
      }
      withdrawError = (await refusalOf(res)).message || 'Die Einreichung konnte nicht zurückgezogen werden.'
    } catch {
      withdrawError = 'Die Einreichung konnte nicht zurückgezogen werden.'
    } finally {
      withdrawing = false
    }
  }

  const ROLE_WORDS: Record<string, string> = { admin: 'Admin', voting: 'stimmberechtigt' }
  const rolesOf = (roles: readonly string[]) => roles.map((r) => ROLE_WORDS[r] ?? r).join(', ')

  async function publish() {
    publishError = null
    publishErrorCode = null
    const res = await fetch(`/api/protocols/${data.protocol.id}/publish`, { method: 'POST' })
    if (res.ok) {
      location.reload()
      return
    }
    // (4) surface the REAL server body inline (e.g. the 422 "Nicht beschlussfähig:
    // X/Y …" quorum message) as an actionable banner, not a modal alert().
    const refusal = await refusalOf(res)
    publishError = refusal.message || 'Veröffentlichung fehlgeschlagen.'
    publishErrorCode = refusal.code
  }

  function scrollToAttendance() {
    document.getElementById('anwesenheit')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
</script>

<PageTitle title={`${data.protocol.title || 'Protokoll'} – ${data.committee.name}`} />

<div class="space-y-6 max-w-4xl">
  <div class="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 bg-surface-2/30">
    <div>
      <div class="font-semibold">{data.protocol.title}</div>
      <div class="text-sm text-ink-muted">
        {new Date(data.protocol.meeting_date).toLocaleDateString('de-DE')}
        {#if data.protocol.location} · {data.protocol.location}{/if}
      </div>
    </div>
    <!-- Pill has no class passthrough: the ml-auto flex-item role moves to a wrapper span. -->
    <span class="ml-auto"><Pill
      tone={STATUS_TONES[data.protocol.status]}
      icon={data.protocol.status === 'draft' ? 'edit' : undefined}
    >{STATUS_LABELS[data.protocol.status]}</Pill></span>
    {#if isAdmin && isEditable}
      <label class="flex items-center gap-2 text-sm cursor-pointer">
        <input
          type="checkbox"
          aria-label="Gastbearbeitung erlaubt"
          checked={data.protocol.guest_edit_enabled}
          onchange={async (e) => {
            const target = e.target as HTMLInputElement
            const res = await fetch(`/api/protocols/${data.protocol.id}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ guestEditEnabled: target.checked }),
            })
            if (!res.ok) {
              alert('Gastbearbeitung konnte nicht geändert werden.')
              target.checked = !target.checked
            }
          }}
        />
        Gastbearbeitung erlaubt
      </label>
    {/if}
  </div>

  <!-- Chips + quorum pill live in one component so a saved click moves both
       without a reload (finding 3). -->
  <AttendanceSection
    attendance={data.attendance}
    advisoryAttendance={data.advisoryAttendance}
    isAdmin={Boolean(isAdmin)}
    lockedReason={attendanceLockedReason}
    protocolId={data.protocol.id}
    onQuorum={(q) => (liveAttendance = q)}
  />

  <section class="space-y-2">
    <h3 class="font-medium">Protokollinhalt</h3>
    {#if isAdmin && isEditable && data.protocol.draftDocumentMissing}
      <p role="status" class="rounded-md border p-3 text-sm">
        Das Entwurfsdokument auf Nextcloud konnte nicht angelegt werden. Der Protokolltext wird hier im Editor gespeichert.
      </p>
    {/if}
    {#if bodyMode === 'collabora' && data.wopiToken}
      <iframe
        src="{data.wopiToken.editorUrl}&lang=de&closebutton=1"
        title="Protokoll bearbeiten"
        class="w-full h-[500px] rounded-md border"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-top-navigation"
      ></iframe>
    {:else if bodyMode === 'unavailable'}
      <p role="alert" class="rounded-md border p-4 text-sm">
        Editor nicht erreichbar. Der Protokolltext liegt als Dokument vor und kann derzeit nicht bearbeitet werden. Bitte später erneut versuchen.
      </p>
    {:else if bodyMode === 'in-app'}
      <!-- R33b: no Collabora editor (files module off, or no ODT) -> in-app body editor. -->
      <ProtocolBodyEditor protocolId={data.protocol.id} bodyHtml={data.protocol.body_html} />
    {:else if !data.protocol.body_html && data.protocol.hasDraftDocument && data.protocol.status !== 'published'}
      <!-- The text of this record is the draft document (ODT), not an in-app body: the page has
           nothing to show, so it points to the document instead of claiming there is no content. -->
      <p class="rounded-md border p-4 text-sm" data-testid="body-in-document">
        Der Protokolltext liegt im Entwurfsdokument (ODT) auf Nextcloud. Beim Freigeben und
        Veröffentlichen wird dieses Dokument übernommen.
      </p>
    {:else}
      <div class="rounded-md border p-4 prose prose-sm max-w-none">
        {@html data.protocol.body_html ?? '<em>Noch kein Inhalt.</em>'}
      </div>
    {/if}
  </section>

  <section class="space-y-2">
    <h3 class="font-medium">Beschlüsse</h3>
    <div class="space-y-2">
      {#each resolutions as resolution (resolution.id)}
        <ResolutionRow
          {resolution}
          isAdmin={canEditResolution(resolution)}
          protocolId={data.protocol.id}
          eligibleVotingCount={data.quorum.eligibleVotingCount}
          attendance={liveAttendance}
          onSave={saveResolution}
          onDelete={deleteResolution}
        />
      {/each}
      {#if newResolution && isAdmin && isEditable}
        <ResolutionRow
          resolution={newResolution}
          isAdmin={true}
          startEditing
          error={newResolutionError}
          protocolId={data.protocol.id}
          eligibleVotingCount={data.quorum.eligibleVotingCount}
          attendance={liveAttendance}
          onSave={createResolution}
          onDelete={() => {}}
          onCancel={cancelNewResolution}
        />
      {/if}
    </div>
    {#if isAdmin && isEditable && !newResolution}
      <Button variant="outline" size="sm" onclick={addResolution}>+ Beschluss hinzufügen</Button>
    {/if}
  </section>

  <section class="space-y-2">
    <h3 class="font-medium">Aufgaben</h3>
    <div class="space-y-2">
      {#each actionItems as item (item.id)}
        <ActionItemRow
          {item}
          isAdmin={isAdmin && isEditable}
          canToggle={Boolean(isAdmin)}
          members={assignees}
          error={actionItemErrors[item.id] ?? null}
          onSave={saveActionItem}
          onCancel={() => setActionItemError(item.id, null)}
          onToggle={async (id, completed) => {
            const res = await fetch(`/api/protocols/${data.protocol.id}/action-items/${id}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ completed }),
            })
            if (res.ok) {
              // Reflect the persisted state locally so the checkbox + line-through
              // track the server (ActionItemRow renders from the `completed` prop).
              actionItems = actionItems.map((x) => (x.id === id ? { ...x, completed } : x))
            } else {
              alert('Status konnte nicht geändert werden.')
            }
          }}
        />
      {/each}
      {#if newActionItem && isAdmin && isEditable}
        <ActionItemRow
          item={newActionItem}
          isAdmin={true}
          startEditing
          members={assignees}
          error={newActionItemError}
          onSave={createActionItem}
          onToggle={() => {}}
          onCancel={cancelNewActionItem}
        />
      {/if}
    </div>
    {#if isAdmin && isEditable && !newActionItem}
      <Button variant="outline" size="sm" onclick={addActionItem}>+ Aufgabe hinzufügen</Button>
    {/if}
  </section>

  {#if approval.submitted || approval.approved}
    <dl class="rounded-lg border px-4 py-3 text-sm space-y-1" data-testid="approval-record">
      {#if approval.submitted}
        <div class="flex flex-wrap gap-x-2">
          <dt class="text-ink-muted">Eingereicht von</dt>
          <dd>{approval.submitted.name}{#if approval.submitted.at}, {stamp(approval.submitted.at)}{/if}</dd>
        </div>
      {/if}
      {#if approval.approved}
        <div class="flex flex-wrap gap-x-2">
          <dt class="text-ink-muted">Freigegeben und veröffentlicht von</dt>
          <dd>{approval.approved.name}{#if approval.approved.at}, {stamp(approval.approved.at)}{/if}</dd>
        </div>
      {/if}
    </dl>
  {/if}

  {#if data.pendingApprovals.length > 0}
    <section class="space-y-2">
      <h3 class="font-medium">Protokollgenehmigung</h3>
      {#each data.pendingApprovals as pending}
        <ProtokollgenehmigungPanel protocol={pending} />
      {/each}
    </section>
  {/if}

  {#if isAdmin || approval.canApprove || approval.canWithdraw || approval.canDelete}
    {#if publishError}
      <!-- (4) inline, actionable 422 banner — the real server quorum body, with a
           scroll affordance to where the admin fixes it, instead of an alert(). -->
      <div class="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
        <div class="font-medium">Veröffentlichung blockiert</div>
        <p class="mt-1">{publishError}</p>
        {#if publishErrorCode !== UNTALLIED_RESOLUTION_CODE}
          <!-- Recording attendance does not help a resolution without a vote. -->
          <div class="mt-2">
            <Button size="sm" variant="outline" onclick={scrollToAttendance}>Anwesenheit erfassen</Button>
          </div>
        {/if}
      </div>
    {/if}
    {#if submitError}
      <div class="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
        <div class="font-medium">Einreichung nicht möglich</div>
        <p class="mt-1">{submitError}</p>
      </div>
    {/if}
    {#if withdrawError}
      <div class="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
        <div class="font-medium">Zurückziehen nicht möglich</div>
        <p class="mt-1">{withdrawError}</p>
      </div>
    {/if}
    {#if deleteError}
      <div class="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
        <div class="font-medium">Löschen nicht möglich</div>
        <p class="mt-1">{deleteError}</p>
      </div>
    {/if}
    <div class="flex flex-wrap items-start gap-2 pt-2 border-t">
      {#if isAdmin && data.protocol.status === 'draft'}
        <Button onclick={submitForVote}>Zur Abstimmung einreichen</Button>
      {/if}
      {#if approval.canApprove}
        <Button onclick={publish}>Freigeben und veröffentlichen</Button>
      {/if}
      {#if approval.canWithdraw}
        <Button variant="outline" onclick={withdrawSubmission}>Zurückziehen</Button>
        <p class="self-center text-sm text-ink-muted">Setzt das Protokoll zurück in den Entwurf.</p>
      {/if}
      {#if approval.canDelete}
        {#if confirmingDelete}
          <div class="ml-auto space-y-2 text-right">
            <p class="text-sm text-ink-muted">Der Entwurf wird endgültig gelöscht. Das lässt sich nicht rückgängig machen.</p>
            <div class="flex justify-end gap-1">
              <Button size="sm" variant="destructive" onclick={deleteDraft}>Endgültig löschen</Button>
              <Button size="sm" variant="outline" onclick={() => (confirmingDelete = false)}>Nicht löschen</Button>
            </div>
          </div>
        {:else}
          <Button class="ml-auto text-red-700" variant="ghost" onclick={() => (confirmingDelete = true)}>Entwurf löschen</Button>
        {/if}
      {/if}
    </div>
  {/if}
  {#if waitingForSecondPerson}
    <div class="rounded-md border p-3 text-sm" data-testid="waiting-for-approval">
      <div class="font-medium">Wartet auf Freigabe durch eine zweite Person</div>
      {#if approval.otherEligibleCount === 0}
        <p class="mt-1 text-ink-muted" data-testid="no-second-approver">
          Unter den direkt zugewiesenen Admin-Rollen und den stimmberechtigten Mitgliedern dieses Gremiums gibt es
          keine zweite Person, die freigeben darf. Rollen, die über Gruppen oder verschachtelte Rollen vergeben
          sind, zählt diese Anzeige nicht mit.
        </p>
      {:else if approval.eligibleApprovers && (approval.eligibleApprovers.length > 0 || approval.unnamedApprovers > 0)}
        <div class="mt-1 text-ink-muted" data-testid="eligible-approvers">
          <p>Freigeben können:</p>
          <ul class="list-disc pl-5">
            <!-- keyed by position: two people can share a name -->
            {#each approval.eligibleApprovers as person, i (i)}
              <li>{person.name} ({rolesOf(person.roles)})</li>
            {/each}
          </ul>
          {#if approval.unnamedApprovers > 0}
            <p>
              und {approval.unnamedApprovers} weitere {approval.unnamedApprovers === 1 ? 'Person' : 'Personen'} ohne Anzeigenamen
            </p>
          {/if}
          <p class="mt-1 text-xs">
            Gezählt werden direkt zugewiesene Admin-Rollen und die stimmberechtigten Mitglieder dieses Gremiums.
          </p>
        </div>
      {/if}
    </div>
  {/if}
</div>
