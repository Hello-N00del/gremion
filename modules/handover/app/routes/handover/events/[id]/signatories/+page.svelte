<script lang="ts">
  import { untrack } from 'svelte'
  import { enhance } from '$app/forms'
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import SignatoryPicker from '$lib/components/handover/SignatoryPicker.svelte'
  import { NO_SUCCESSOR, isErasedUserId } from '$lib/handover/gate-view'
  import { errorLabel } from '$lib/handover/meta'
  import type { ActionData, PageData } from './$types'

  // Who signs this handover: the outgoing person, the successor, a countersignature when the track asks for one, and, when
  // there is no successor, a witness. The witness signs INSTEAD of a successor, and only together with the person's
  // confirmation that there is no successor (the action records it as the event's 'no successor' gap). The page decides
  // nothing about who may do this: the load refused everybody but an admin. After a signature a row can only change when its
  // person was erased before they signed; the other rows are sent as they are (a disabled picker keeps its value).
  let { data, form }: { data: PageData; form?: ActionData } = $props()

  const event = $derived(data.event)
  const heading = $derived($t('handover.event.designate.title'))
  const currentOf = (kind: string): string => event.signatories.find((s) => s.partyKind === kind)?.userId ?? ''
  const signed = $derived(event.signatories.some((s) => s.signedAt !== null))
  // a row is frozen when the designation is locked, or when somebody signed and the row's person is not the erased one
  // the witness row also opens when the successor is the erased one: the leaf lets a witness take a vacant successor's slot
  const rowLocked = (kind: string): boolean =>
    data.locked || (signed && !isErasedUserId(currentOf(kind)) && !(kind === 'witness' && isErasedUserId(currentOf('incoming'))))

  let incoming = $state(untrack(() => currentOf('incoming')))
  let noSuccessor = $state(untrack(() => event.gaps.some((g) => g.code === NO_SUCCESSOR && g.sectionId === null && g.stepKey === null)))
  const failed = $derived((form as { action?: string; error?: string } | null) ?? null)
  const showWitness = $derived(incoming === '')
  const showCountersign = $derived(Boolean(data.track?.countersignRequired) || currentOf('countersign') !== '')
</script>

<PageTitle title={heading} />

<div class="page-head">
  <div>
    <p class="designate-back"><a class="btn btn-sm designate-link" href="/handover/events/{event.id}">{$t('handover.event.designate.back')}</a></p>
    <h1 class="page-title">{heading}</h1>
    <div class="page-sub">{$t('handover.event.designate.intro')}</div>
  </div>
</div>

{#if data.frozen}
  <p class="designate-notice" role="status">{$t('handover.event.designate.frozen')}</p>
{:else if data.locked}
  <p class="designate-notice" role="status">{$t('handover.event.designate.locked')}</p>
{/if}

{#if failed?.error && failed.action === 'designate'}
  <p class="designate-error" role="alert">{errorLabel(failed.error)}</p>
{/if}

<form class="designate-form" method="POST" action="?/designate" use:enhance>
  <SignatoryPicker name="outgoing" label={$t('handover.party.outgoing')} value={currentOf('outgoing')} members={data.members} others={data.others} allowNone={false} disabled={rowLocked('outgoing')} />
  <SignatoryPicker
    name="incoming"
    label={$t('handover.party.incoming')}
    value={currentOf('incoming')}
    members={data.members}
    others={data.others}
    disabled={rowLocked('incoming')}
    onchange={(v) => (incoming = v)}
  />
  {#if showWitness}
    <SignatoryPicker name="witness" label={$t('handover.party.witness')} value={currentOf('witness')} members={data.members} others={data.others} disabled={rowLocked('witness')} />
    {#if !data.locked}
      <label class="designate-check" for="handover-no-successor">
        <input type="checkbox" id="handover-no-successor" name="noSuccessor" bind:checked={noSuccessor} />
        <span>{$t('handover.event.designate.noSuccessor')}</span>
      </label>
      <p class="designate-help">{$t('handover.event.designate.noSuccessorHelp')}</p>
    {/if}
  {/if}
  {#if showCountersign}
    <SignatoryPicker name="countersign" label={$t('handover.party.countersign')} value={currentOf('countersign')} members={data.members} others={data.others} disabled={rowLocked('countersign')} />
  {/if}
  {#if !data.locked}
    <button type="submit" class="btn btn-primary designate-btn">{$t('handover.event.designate.save')}</button>
  {/if}
</form>

<style>
  .designate-back {
    margin: 0 0 8px;
  }
  .designate-link,
  .designate-btn {
    min-height: var(--touch-target-min);
  }
  .designate-form {
    display: flex;
    flex-direction: column;
    gap: 14px;
    max-width: 480px;
  }
  .designate-notice {
    margin: 0 0 12px;
    padding: 8px 12px;
    font-size: 13px;
    color: var(--ink-2);
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .designate-error {
    margin: 0 0 12px;
    font-size: 13px;
    color: var(--danger, #b3261e);
  }
  .designate-check {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: var(--touch-target-min);
    font-size: 14px;
  }
  .designate-help {
    margin: -8px 0 0;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .designate-btn {
    align-self: flex-start;
  }
</style>
