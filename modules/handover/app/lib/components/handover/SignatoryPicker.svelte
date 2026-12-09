<script lang="ts">
  import { t } from '$lib/i18n'
  import { isErasedUserId } from '$lib/handover/gate-view'
  import type { PersonOption } from '$lib/handover/screens'

  // Picks one person for a role (outgoing, successor, witness, countersignature) from the members of the units of the
  // track, with everybody else the install knows under a heading of their own: a witness or a person of another unit is a
  // free pick. The person the row holds now is always there, even when no list has them (a person who left, an erased
  // one). A disabled row still sends its value (a hidden field), so a row that is locked is posted as it is.
  let {
    name,
    label,
    value,
    members,
    others,
    allowNone = true,
    disabled = false,
    onchange,
  }: {
    name: string
    label: string
    value: string
    members: readonly PersonOption[]
    others: readonly PersonOption[]
    /** An empty choice that means nobody (the successor can be named later); without it the empty choice is the prompt to choose. */
    allowNone?: boolean
    disabled?: boolean
    onchange?: (value: string) => void
  } = $props()

  const uid = $props.id()
  // the select is the person's own from the first change on; the prop is where it starts
  let current = $state<string | null>(null)
  const chosen = $derived(current ?? value)
  const known = $derived(new Set([...members, ...others].map((p) => p.userId)))
  const leftover = $derived(chosen !== '' && !known.has(chosen))
</script>

<div class="picker-row">
  <label class="picker-label" for="{uid}-select">{label}</label>
  {#if disabled}<input type="hidden" {name} value={chosen} />{/if}
  <select
    id="{uid}-select"
    class="picker-select"
    name={disabled ? undefined : name}
    {disabled}
    value={chosen}
    onchange={(e) => {
      current = e.currentTarget.value
      onchange?.(current)
    }}
  >
    <option value="">{allowNone ? $t('handover.event.designate.none') : $t('handover.event.new.choose')}</option>
    {#if leftover}
      <option value={chosen}>{isErasedUserId(chosen) ? $t('handover.event.designate.erasedPerson') : chosen}</option>
    {/if}
    {#if members.length > 0}
      <optgroup label={$t('handover.event.designate.members')}>
        {#each members as p (p.userId)}<option value={p.userId}>{p.name}</option>{/each}
      </optgroup>
    {/if}
    {#if others.length > 0}
      <optgroup label={$t('handover.event.designate.others')}>
        {#each others as p (p.userId)}<option value={p.userId}>{p.name}</option>{/each}
      </optgroup>
    {/if}
  </select>
</div>

<style>
  .picker-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-height: var(--touch-target-min);
  }
  .picker-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .picker-select {
    box-sizing: border-box;
    width: 100%;
    min-height: var(--touch-target-min);
    padding: 8px 10px;
    font-size: 16px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--surface);
    color: inherit;
  }
</style>
