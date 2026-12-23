<script lang="ts">
  import { t } from '$lib/i18n'
  import { Input } from '$lib/components/ui/input'
  import { Button } from '$lib/components/ui/button'
  import { computeResult, type MajorityRule } from '$lib/governance/compute-result'
  import { isUntalliedResolution } from '$lib/governance/resolution-vote-state'
  import { checkResolutionAgainstAttendance, type AttendanceBasis } from '$lib/governance/resolution-plausibility'

  interface Resolution {
    id?: string
    sequence_nr: number
    global_nr?: string | null
    text: string
    votes_yes: number
    votes_no: number
    votes_abstain: number
    result: 'passed' | 'rejected' | 'withdrawn'
    // The editor creates the three majority rules; consent/support_threshold and
    // acclamation rows come from the API until the Phase-2 row UI lands
    // (TASK-206-A: that port needs the not-taken input.svelte change, TASK-165).
    required_majority: 'simple' | 'two_thirds' | 'absolute'
    // Phase-2 row shape as the API returns it (R28 review). Optional so the
    // protocol page's row type stays assignable both ways; an acclamation row
    // carries NULL tallies at runtime, a support_threshold row its fraction.
    adoption_mode?: 'tally' | 'acclamation'
    decision_rule_params?: { fraction?: number } | null
  }

  let { resolution, isAdmin, protocolId, eligibleVotingCount = 0, attendance = null, startEditing = false, error = null, onSave, onDelete, onCancel }: {
    resolution: Resolution
    isAdmin: boolean
    protocolId: string
    // The eligible voting count for the `absolute` rule's display mirror; the
    // server is still the authority. Defaults to 0 so the row renders even before
    // the roster is known (only the `absolute` preview depends on it).
    eligibleVotingCount?: number
    // The attendance as the roster shows it now. With it the form refuses, before
    // sending, what the server refuses too: a decision of a meeting that is not
    // beschlussfähig, or more votes than members present. Without it (null) only
    // the server judges.
    attendance?: AttendanceBasis | null
    // An unsaved draft (no id) opens as the entry form; Abbrechen then discards it
    // through `onCancel` instead of just closing the editor.
    startEditing?: boolean
    // A refusal from the server for the last save, shown inside the form.
    error?: string | null
    // May resolve to `false` when the save was refused: the form then stays open
    // so the typed text is not lost.
    onSave: (r: Resolution) => void | boolean | Promise<void | boolean>
    onDelete: (id: string) => void
    onCancel?: () => void
  } = $props()

  const uid = $props.id()
  let editing = $state(startEditing)
  let draft = $state({ ...resolution })
  // A decision is stored only with its text (the server refuses it too).
  let textMissing = $state(false)

  // A new decision is stored with all three counts; a cleared field is not a 0.
  let countsMissing = $state(false)
  // Why the decision does not fit the meeting (server wording, shared rule).
  let misfit = $state<string | null>(null)
  // True while onSave is pending: the save cannot be repeated or cancelled.
  let saving = $state(false)
  // "✕" only asks; the decision is deleted after the second step.
  let confirmingDelete = $state(false)

  const countIsBlank = (v: unknown) => v === null || v === undefined || v === ''

  async function save() {
    if (saving) return
    if (typeof draft.text !== 'string' || draft.text.trim() === '') {
      textMissing = true
      return
    }
    textMissing = false
    // An unsaved draft is a tally row whose counts are stored as typed, so a
    // blank one would become a counted 0. Existing rows keep the server's rule.
    countsMissing =
      !resolution.id &&
      draft.adoption_mode !== 'acclamation' &&
      (countIsBlank(draft.votes_yes) || countIsBlank(draft.votes_no) || countIsBlank(draft.votes_abstain))
    if (countsMissing) return
    misfit = attendance
      ? (checkResolutionAgainstAttendance(
          { ...draft, adoption_mode: draft.adoption_mode ?? resolution.adoption_mode },
          attendance,
        )?.message ?? null)
      : null
    if (misfit) return
    saving = true
    try {
      const ok = await onSave(draft)
      if (ok !== false) editing = false
    } finally {
      saving = false
    }
  }

  function cancel() {
    if (saving) return
    textMissing = false
    countsMissing = false
    misfit = null
    editing = false
    onCancel?.()
  }

  const RESULT_LABEL: Record<string, string> = {
    passed: $t('members.adopted'),
    rejected: $t('members.rejected'),
    withdrawn: $t('protocols.withdrawn'),
  }
  const RESULT_CLASS: Record<string, string> = {
    passed: 'text-green-700',
    rejected: 'text-red-700',
    withdrawn: 'text-ink-muted',
  }
  const RULE_LABEL: Record<MajorityRule, string> = {
    simple: $t('protocols.simpleMajority'),
    two_thirds: $t('protocols.twoThirdsMajority'),
    absolute: $t('protocols.absoluteMajority'),
    consent: $t('protocols.consensus'),
    support_threshold: $t('protocols.supportThreshold'),
  }

  // Rule labels are keyed by the full five-rule vocabulary; the row type keeps
  // the editor's three, but API rows carry consent/support_threshold too.
  const ruleOf = (r: Resolution): MajorityRule => r.required_majority as MajorityRule
  const isAcclamation = $derived(resolution.adoption_mode === 'acclamation')

  // A counted row whose counts are all zero (or empty) has not been voted on yet:
  // a fresh row is created as 0/0/0 and the server computes "rejected" for it,
  // which must not be shown as a decision (finding 7). The predicate is the one
  // the server's submit and publish gates use (resolution-vote-state.ts), so the
  // row and the server agree: withdrawn rows keep their verdict, acclamation rows
  // carry a declared result and no tally by design, and a consent row with an
  // empty tally is ADOPTED (silence adopts), not a missing vote.
  const hasNoVote = $derived(isUntalliedResolution(resolution))
  // In the editor a cleared field (null or '') is a missing count, which the
  // $t('protocols.votesIncomplete') line below explains; only explicit zeros mean "not
  // voted yet".
  const isBlank = (v: unknown) => v === null || v === undefined || v === ''
  const draftHasNoVote = $derived(
    !isBlank(draft.votes_yes) &&
      !isBlank(draft.votes_no) &&
      !isBlank(draft.votes_abstain) &&
      isUntalliedResolution(draft),
  )

  // INV-5: the result shown while editing is COMPUTED from the fixed rule +
  // tallies — never an admin's free hand. A withdrawn resolution keeps its
  // withdrawn verdict; an acclamation row shows the chair's declared result
  // (nothing is computed); otherwise mirror the server's evaluator, including
  // the support_threshold fraction stored on the row.
  const previewResult = $derived(
    draft.result === 'withdrawn'
      ? 'withdrawn'
      : isAcclamation
        ? draft.result
        : computeResult(
            draft.votes_yes,
            draft.votes_no,
            ruleOf(draft),
            eligibleVotingCount,
            draft.decision_rule_params?.fraction,
          ),
  )
  // Why no verdict can be shown: a support_threshold row without a declared
  // fraction lacks its rule parameter; otherwise a tally is missing.
  const missingCause = $derived(
    ruleOf(draft) === 'support_threshold' && typeof draft.decision_rule_params?.fraction !== 'number'
      ? $t('protocols.ruleIncomplete')
      : $t('protocols.votesIncomplete'),
  )
</script>

{#if editing && isAdmin}
  <div class="rounded-md border p-3 space-y-2">
    <Input bind:value={draft.text} placeholder={$t('protocols.resolutionText')} aria-label={$t('protocols.resolutionText')} aria-invalid={textMissing || undefined} />
    {#if textMissing || countsMissing || misfit || error}
      <p role="alert" class="text-sm text-red-700">{textMissing
        ? $t('protocols.pleaseEnterResolutionText')
        : countsMissing
          ? $t('protocols.pleaseEnterAllThree')
          : (misfit ?? error)}</p>
    {/if}
    <div class="flex flex-wrap items-center gap-2">
      <!-- Visible labels (finding 7): the tally fields were announced only by
           their placeholders, which vanish once a number is typed. -->
      <div class="flex flex-col gap-0.5">
        <label for="{uid}-yes" class="text-xs text-ink-muted">{$t('protocols.yes')}</label>
        <Input id="{uid}-yes" type="number" inputmode="numeric" min="0" bind:value={draft.votes_yes} class="w-16 pointer-coarse:w-20" />
      </div>
      <div class="flex flex-col gap-0.5">
        <label for="{uid}-no" class="text-xs text-ink-muted">{$t('protocols.no')}</label>
        <Input id="{uid}-no" type="number" inputmode="numeric" min="0" bind:value={draft.votes_no} class="w-16 pointer-coarse:w-20" />
      </div>
      <div class="flex flex-col gap-0.5">
        <label for="{uid}-abstain" class="text-xs text-ink-muted">{$t('protocols.abstention')}</label>
        <Input id="{uid}-abstain" type="number" inputmode="numeric" min="0" bind:value={draft.votes_abstain} class="w-24" />
      </div>
      {#if resolution.id}
        <!-- INV-5: the decision rule is FIXED at creation; an existing resolution
             shows it locked, never as an editable selector. -->
        <span class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs text-ink-muted">
          {$t('protocols.setAtCreation', { v: RULE_LABEL[ruleOf(draft)] })}
        </span>
      {:else}
        <select bind:value={draft.required_majority} class="rounded-md border px-2 py-1 text-sm" aria-label={$t('protocols.requiredMajority')}>
          <option value="simple">{$t('protocols.simpleMajority')}</option>
          <option value="two_thirds">{$t('protocols.twoThirdsMajority')}</option>
          <option value="absolute">{$t('protocols.absoluteMajority')}</option>
        </select>
      {/if}
    </div>
    <!-- INV-5: result is computed, not chosen. Shown read-only, tagged 'berechnet'.
         Not while a refusal is shown: next to "Nicht beschlussfähig" a computed
         "Angenommen" would read as if the decision had been taken. -->
    {#if misfit || error}
      <!-- the refusal above says why nothing is stored -->
    {:else if draftHasNoVote}
      <!-- Nothing counted yet: a computed "Abgelehnt" for 0/0/0 would read as a
           decision that was never taken (finding 7). -->
      <div class="text-sm text-ink-muted">{$t('protocols.resultNoVoteYet')}</div>
    {:else if previewResult && isAcclamation && previewResult !== 'withdrawn'}
      <div class="text-sm {RESULT_CLASS[previewResult]}">
        {$t('protocols.result', { v: RESULT_LABEL[previewResult] })} <span class="text-xs text-ink-muted">{$t('protocols.declaredByAcclamation')}</span>
      </div>
    {:else if previewResult}
      <div class="text-sm {RESULT_CLASS[previewResult]}">
        {$t('protocols.result', { v: RESULT_LABEL[previewResult] })} <span class="text-xs text-ink-muted">{$t('protocols.calculated')}</span>
      </div>
    {:else}
      <!-- computeResult is null when a tally or the rule's parameter is missing:
           no verdict is shown rather than a guessed one, and the cause is named;
           the server computes the authoritative result. -->
      <div class="text-sm text-ink-muted">{$t('protocols.resultCannotBeCalculated', { missingCause })}</div>
    {/if}
    <div class="flex gap-2">
      <Button size="sm" onclick={save} disabled={saving}>{$t('settings.general.save')}</Button>
      <Button size="sm" variant="ghost" onclick={cancel} disabled={saving}>{$t('members.new.cancel')}</Button>
      {#if resolution.id && draft.result !== 'withdrawn'}
        <Button
          size="sm"
          variant="ghost"
          class="text-red-700"
          onclick={() => { draft.result = 'withdrawn'; onSave(draft); editing = false }}
        >{$t('protocols.withdraw')}</Button>
      {/if}
    </div>
  </div>
{:else}
  <div class="flex items-start justify-between rounded-md border px-3 py-2">
    <div>
      {#if resolution.global_nr}
        <span class="text-xs font-mono text-ink-muted mr-2">{resolution.global_nr}</span>
      {/if}
      <span>{resolution.text}</span>
      {#if hasNoVote}
        <div class="text-sm text-ink-muted">{$t('protocols.noVoteYet')}</div>
      {:else}
      <div class="text-sm {RESULT_CLASS[resolution.result]}">
        {RESULT_LABEL[resolution.result]}
        {#if isAcclamation}
          <!-- Acclamation: the chair declared the outcome; there is no tally to
               show and the stored rule is inert (mirror of /beschluesse). -->
          <span class="text-xs text-ink-muted">{$t('protocols.byAcclamation')}</span>
        {:else}
          {resolution.votes_abstain === 1 ? $t('protocols.yesNoAbstention', { yes: resolution.votes_yes, no: resolution.votes_no, abstain: resolution.votes_abstain }) : $t('protocols.yesNoAbstentions', { yes: resolution.votes_yes, no: resolution.votes_no, abstain: resolution.votes_abstain })}
          <span class="text-xs text-ink-muted">· {RULE_LABEL[ruleOf(resolution)]}</span>
        {/if}
      </div>
      {/if}
    </div>
    {#if isAdmin}
      {#if confirmingDelete}
        <div class="ml-2 shrink-0 space-y-2 text-right">
          <p class="text-sm text-ink-muted">{$t('protocols.resolutionWillBeDeleted')}</p>
          <div class="flex justify-end gap-1">
            <Button
              size="sm"
              variant="destructive"
              onclick={() => { confirmingDelete = false; if (resolution.id) onDelete(resolution.id) }}
            >{$t('protocols.deletePermanently')}</Button>
            <Button size="sm" variant="outline" onclick={() => (confirmingDelete = false)}>{$t('protocols.doNotDelete')}</Button>
          </div>
        </div>
      {:else}
        <div class="flex gap-1 ml-2 shrink-0">
          <Button size="sm" variant="ghost" onclick={() => editing = true}>{$t('protocols.edit')}</Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={$t('protocols.deleteResolution', { text: resolution.text })}
            onclick={() => (confirmingDelete = true)}
          >✕</Button>
        </div>
      {/if}
    {/if}
  </div>
{/if}
