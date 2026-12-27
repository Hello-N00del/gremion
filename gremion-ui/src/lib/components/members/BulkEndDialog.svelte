<script lang="ts" module>
  import type { BasisInput } from './basis'

  export interface OfficeHolder {
    tenureId: string
    office: string
    name: string
  }

  /** What was typed, as it waits out the trip to the second factor. */
  export interface BulkEndInput {
    tenureIds: string[]
    date: string
    basis: BasisInput
  }

  /** The most offices one request ends. */
  export const MAX_BULK = 200
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import { lang, t } from '$lib/i18n'
  import { Dialog, DialogFooter, DialogHeader, DialogTitle } from '$lib/components/ui/dialog'
  import { Button } from '$lib/components/ui/button'
  import { DateTimeFieldDe } from '$lib/components/ui/date-field'
  import BasisFields from './BasisFields.svelte'
  import { basisBody, basisProblem, emptyBasis } from './basis'
  import { BUTTON, attempt, type CameBack } from './member-answers'
  import { todayIso } from './term-state'

  let {
    holders,
    preselected = [],
    initial,
    cameBack = false,
    onClose,
    onDone,
    onStepUp,
  }: {
    holders: OfficeHolder[]
    preselected?: string[]
    initial?: BulkEndInput
    /** Back from a trip: a new demand for the same one is said, not followed. */
    cameBack?: CameBack
    onClose: () => void
    onDone: (notices: string[]) => void | Promise<void>
    onStepUp: (input: BulkEndInput, via?: 'confirm') => void
  } = $props()

  // The dialog is mounted when it opens, so its fields start from what it was opened with.
  const start = untrack(() => ({
    ids: (initial?.tenureIds ?? preselected).filter((id) => holders.some((h) => h.tenureId === id)),
    date: initial?.date ?? todayIso(),
    basis: initial ? { ...initial.basis } : emptyBasis(),
  }))
  let selected = $state<string[]>(start.ids)
  let date = $state(start.date)
  let basis = $state<BasisInput>(start.basis)
  let back = $state(untrack(() => cameBack))
  let error = $state('')
  let busy = $state(false)

  // one written reason for every office that ends, and the kind of record it rests on
  const RULES = { kind: true, note: true }
  const count = $derived(selected.length)
  const allSelected = $derived(holders.length > 0 && count === holders.length)
  const ready = $derived(count > 0 && count <= MAX_BULK && date !== '' && basisProblem(basis, RULES) === null)

  function toggleAll() {
    selected = allSelected ? [] : holders.map((h) => h.tenureId)
  }

  async function confirm() {
    if (!ready || busy) return
    busy = true
    error = ''
    // an end of today takes effect at once; another day is a planned (or a recorded) end
    const when = date === todayIso() ? { now: true } : { endedOn: date }
    const sent = { tenureIds: holders.map((h) => h.tenureId).filter((id) => selected.includes(id)), ...when, basis: basisBody(basis) }
    const out = await attempt('/api/rights/tenures/end-bulk', 'POST', sent, $t, back)
    busy = false
    if (out.kind === 'step_up') {
      const typed = { tenureIds: [...selected], date, basis: { ...basis } }
      return out.via ? onStepUp(typed, out.via) : onStepUp(typed)
    }
    back = false
    if (out.kind === 'error') {
      error = out.text
      return
    }
    await onDone(out.notices)
  }
</script>

<Dialog open onClose={() => { if (!busy) onClose() }} lang={$lang} class="max-h-[90dvh] overflow-y-auto">
  <DialogHeader>
    <DialogTitle class="text-rust">{$t('members.admin.detail.bulk.title')}</DialogTitle>
  </DialogHeader>

  <fieldset class="flex min-w-0 flex-col gap-1">
    <legend class="text-sm font-medium">{$t('members.admin.detail.bulk.holders')}</legend>
    {#if holders.length > 1}
      <label class="flex min-h-[var(--touch-target-min)] items-center gap-3 text-base">
        <input
          type="checkbox"
          class="size-5"
          aria-label={$t('members.admin.detail.bulk.select_all')}
          checked={allSelected}
          onchange={toggleAll}
        />
        {$t('members.admin.detail.bulk.select_all')}
      </label>
    {/if}
    <div class="max-h-48 overflow-y-auto">
      {#each holders as h (h.tenureId)}
        <label class="flex min-h-[var(--touch-target-min)] items-center gap-3 text-base">
          <input
            type="checkbox"
            class="size-5 shrink-0"
            aria-label="{h.name} · {h.office}"
            value={h.tenureId}
            bind:group={selected}
          />
          <span class="min-w-0 break-words">{h.name} · {h.office}</span>
        </label>
      {/each}
    </div>
  </fieldset>

  <div class="flex flex-col gap-1">
    <label for="bulk-date" class="text-sm font-medium">{$t('members.admin.detail.bulk.date')}</label>
    <DateTimeFieldDe
      id="bulk-date"
      label={$t('members.admin.detail.bulk.date')}
      dateOnly
      bind:value={date}
      class="[&_button]:min-h-[var(--touch-target-min)] [&_input]:min-h-[var(--touch-target-min)] [&_input]:text-base"
    />
  </div>

  <BasisFields id="bulk-basis" bind:value={basis} rules={RULES} noteLabel={$t('members.admin.detail.bulk.reason')} counter />

  {#if count > MAX_BULK}
    <p class="text-sm text-rust" role="status">{$t('members.admin.detail.answer.too_many_ids')}</p>
  {:else if count > 0}
    <p class="text-sm font-medium">
      {count === 1 ? $t('members.admin.detail.bulk.question_one') : $t('members.admin.detail.bulk.question_many', { count })}
    </p>
  {/if}
  {#if error}
    <p class="text-sm text-rust" role="alert">{error}</p>
  {/if}

  <DialogFooter>
    <Button variant="outline" class={BUTTON} onclick={onClose} disabled={busy}>{$t('members.new.cancel')}</Button>
    <Button variant="destructive" class={BUTTON} onclick={confirm} disabled={!ready || busy}>
      {count === 1 ? $t('members.admin.detail.bulk.confirm_one') : $t('members.admin.detail.bulk.confirm_many', { count })}
    </Button>
  </DialogFooter>
</Dialog>
