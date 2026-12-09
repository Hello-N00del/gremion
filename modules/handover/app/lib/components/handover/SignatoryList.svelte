<script lang="ts">
  import { lang, t } from '$lib/i18n'
  import { isErasedUserId } from '$lib/handover/gate-view'
  import { formatMoment } from '$lib/handover/format'
  import { partyLabel, type PartyKind } from '$lib/handover/meta'
  import type { Signatory } from '$lib/server/handover/backend/events-client'
  import SignButton from './SignButton.svelte'

  // Who signs a handover, in which role, and who has signed (with the capacity they signed in and when). The sign button
  // is under the person's OWN row and only when it is their turn (the load decides: `mySignatoryId`). A person who was
  // erased on request is marked; the admin is told that the handover cannot be completed until that person is replaced,
  // and offered the replacement, also after another signature exists (the designation is closed then, except for this).
  let {
    eventId,
    signatories,
    state,
    frozen,
    mySignatoryId,
    vacant,
    admin,
    error = null,
  }: {
    eventId: string
    signatories: readonly Signatory[]
    state: string
    frozen: boolean
    mySignatoryId: string | null
    vacant: boolean
    admin: boolean
    error?: string | null
  } = $props()

  const designateHref = $derived(`/handover/events/${eventId}/signatories`)
  const open = $derived(state !== 'SIGNED')
</script>

<section class="sigs" aria-labelledby="sigs-title">
  <h2 id="sigs-title" class="sigs-title">{$t('handover.event.signatories.heading')}</h2>

  {#if vacant && admin}
    <p class="sigs-alert" role="alert">{$t('handover.event.signatories.erasedAdmin')}</p>
    <a class="btn sigs-link" href={designateHref}>{$t('handover.event.signatories.replace')}</a>
  {/if}

  {#if signatories.length === 0}
    <p class="sigs-empty">{$t('handover.event.signatories.none')}</p>
  {:else}
    <ul class="sigs-list">
      {#each signatories as s (s.id)}
        <li class="sigs-item">
          <div class="sigs-line">
            <span class="sigs-name">{isErasedUserId(s.userId) ? $t('handover.event.designate.erasedPerson') : s.displayName}</span>
            <span class="sigs-party">{partyLabel(s.partyKind as PartyKind)}</span>
          </div>
          {#if s.signedAt}
            <p class="sigs-status">{$t('handover.event.signatories.signed', { when: formatMoment(s.signedAt, $lang) })}</p>
            {#if s.capacity}<p class="sigs-capacity">{$t('handover.event.signatories.capacityFor', { capacity: s.capacity })}</p>{/if}
          {:else if isErasedUserId(s.userId)}
            <p class="sigs-status">{$t('handover.event.signatories.erased')}</p>
          {:else}
            <p class="sigs-status">{$t('handover.event.signatories.unsigned')}</p>
          {/if}
          {#if mySignatoryId === s.id}
            <SignButton signatoryId={s.id} {error} />
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if admin && open && !frozen && !vacant}
    <a class="btn sigs-link" href={designateHref}>{$t('handover.event.changeSignatories')}</a>
  {/if}
</section>

<style>
  .sigs {
    min-width: 0;
  }
  .sigs-title {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 600;
  }
  .sigs-list {
    margin: 0 0 8px;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .sigs-item {
    min-width: 0;
  }
  .sigs-line {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    align-items: baseline;
  }
  .sigs-name {
    font-size: 14px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .sigs-party {
    font-size: 13px;
    color: var(--ink-2);
  }
  .sigs-status,
  .sigs-capacity {
    margin: 2px 0 0;
    font-size: 13px;
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
  .sigs-empty {
    margin: 0;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .sigs-alert {
    margin: 0 0 8px;
    padding: 8px 12px;
    font-size: 13px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .sigs-link {
    min-height: var(--touch-target-min);
  }
</style>
