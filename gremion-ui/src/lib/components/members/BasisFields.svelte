<script lang="ts">
  import { lang, t } from '$lib/i18n'
  import { FIELD } from './member-answers'
  import { NOTE_MAX, basisProblem, type BasisInput, type BasisRules } from './basis'

  let {
    value = $bindable(),
    id,
    rules = {},
    noteLabel,
    counter = false,
  }: {
    value: BasisInput
    /** Prefix of the field ids: unique on the page. */
    id: string
    rules?: BasisRules
    /** The label of the note field when it is not the standard one (a required reason). */
    noteLabel?: string
    /** Show how much of the note is used. */
    counter?: boolean
  } = $props()

  const problem = $derived(basisProblem(value, rules))
</script>

<div class="flex w-full flex-col gap-3" lang={$lang}>
  <label class="flex flex-col gap-1 text-sm font-medium" for={`${id}-kind`}>
    {$t('members.admin.detail.basis.kind')}
    <select id={`${id}-kind`} class={FIELD} bind:value={value.kind}>
      <option value="">{$t('members.pleaseSelect')}</option>
      <option value="election">{$t('members.admin.detail.basis.election')}</option>
      <option value="decision">{$t('members.admin.detail.basis.decision')}</option>
      <option value="paper">{$t('members.admin.detail.basis.paper')}</option>
    </select>
  </label>
  <label class="flex flex-col gap-1 text-sm font-medium" for={`${id}-ref`}>
    {$t('members.admin.detail.basis.ref')}
    <input id={`${id}-ref`} type="text" class={FIELD} autocomplete="off" bind:value={value.ref} />
  </label>
  <label class="flex flex-col gap-1 text-sm font-medium" for={`${id}-note`}>
    {noteLabel ?? $t('members.admin.detail.basis.note')}
    <textarea id={`${id}-note`} class={FIELD} rows="3" maxlength={NOTE_MAX} bind:value={value.note} aria-describedby={counter ? `${id}-count` : undefined}></textarea>
  </label>
  {#if counter}
    <p id={`${id}-count`} class="text-sm text-ink-muted">{$t('members.admin.detail.basis.count', { used: value.note.trim().length, max: NOTE_MAX })}</p>
  {/if}
  {#if problem === 'address'}
    <p class="text-sm text-rust" role="alert">{$t('members.admin.detail.basis.no_address')}</p>
  {:else if problem === 'ref'}
    <p class="text-sm text-rust" role="alert">{$t('members.admin.detail.basis.bad_ref')}</p>
  {/if}
</div>
