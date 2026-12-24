<script lang="ts" module>
  import type { BasisInput } from './basis'

  export interface VotingInput {
    voting: boolean
    basis: BasisInput
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import { lang, t } from '$lib/i18n'
  import Icon from '$lib/components/ui/Icon.svelte'
  import { Button } from '$lib/components/ui/button'
  import BasisFields from './BasisFields.svelte'
  import { basisBody, basisProblem, emptyBasis } from './basis'
  import { BUTTON, attempt } from './member-answers'

  let {
    membershipId,
    voting,
    unitName,
    canManage,
    ownVote = false,
    initial,
    cameBack = false,
    onChanged,
    onStepUp,
  }: {
    membershipId: string
    voting: boolean
    unitName: string
    canManage: boolean
    /** this is the reader's own vote: the change is shown, not offered, with the reason */
    ownVote?: boolean
    initial?: VotingInput
    cameBack?: boolean
    onChanged: (notices: string[]) => void | Promise<void>
    onStepUp: (input: VotingInput) => void
  } = $props()

  // the value the open form would set; null while it is closed
  let next = $state<boolean | null>(untrack(() => initial?.voting ?? null))
  let basis = $state<BasisInput>(untrack(() => (initial ? { ...initial.basis } : emptyBasis())))
  let back = $state(untrack(() => cameBack))
  let error = $state('')
  let busy = $state(false)

  // giving the vote names what it rests on; withdrawing it may name it
  const rules = $derived({ kind: next === true || basis.note.trim() !== '' || basis.ref.trim() !== '' })
  const ready = $derived(next !== null && basisProblem(basis, rules) === null)

  const reasonId = $props.id()

  async function save() {
    if (!ready || busy) return
    busy = true
    error = ''
    const body = basisBody(basis)
    const out = await attempt(`/api/rights/memberships/${encodeURIComponent(membershipId)}/voting`, 'PATCH', { voting: next, ...(body ? { basis: body } : {}) }, $t, back)
    busy = false
    if (out.kind === 'step_up') return onStepUp({ voting: next!, basis: { ...basis } })
    back = false
    if (out.kind === 'error') {
      error = out.text
      return
    }
    next = null
    await onChanged(out.notices)
  }
</script>

<div class="flex min-w-0 flex-col gap-2" lang={$lang}>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <span class="inline-flex items-center gap-1 text-sm">
      <Icon name={voting ? 'check' : 'x'} size={12} aria-hidden="true" />
      {voting ? $t('members.admin.committee.votes') : $t('members.admin.committee.no_vote')}
    </span>
    {#if ownVote || (canManage && next === null)}
      <Button
        variant="outline"
        class={BUTTON}
        disabled={ownVote}
        aria-describedby={ownVote ? reasonId : undefined}
        aria-label={voting ? $t('members.admin.detail.vote.withdraw_in', { unit: unitName }) : $t('members.admin.detail.vote.give_in', { unit: unitName })}
        onclick={() => (next = !voting)}
      >
        {voting ? $t('members.admin.detail.vote.withdraw') : $t('members.admin.detail.vote.give')}
      </Button>
    {/if}
  </div>
  {#if ownVote}
    <p id={reasonId} class="text-sm text-ink-muted">{$t('members.admin.detail.vote.own')}</p>
  {/if}
  {#if canManage && next !== null}
    <BasisFields id={`vote-${membershipId}`} bind:value={basis} {rules} />
    <div class="flex flex-wrap justify-end gap-2">
      <Button variant="outline" class={BUTTON} disabled={busy} onclick={() => (next = null)}>{$t('members.new.cancel')}</Button>
      <Button class={BUTTON} disabled={!ready || busy} onclick={save}>{$t('members.admin.detail.save')}</Button>
    </div>
  {/if}
  {#if error}
    <p class="text-sm text-rust" role="alert">{error}</p>
  {/if}
</div>
