<script lang="ts">
  import { enhance } from '$app/forms'
  import { lang, t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import SignatoryPicker from '$lib/components/handover/SignatoryPicker.svelte'
  import { formatDay } from '$lib/handover/format'
  import { errorLabel } from '$lib/handover/meta'
  import type { ActionData, PageData } from './$types'

  // Starting a handover (admin only: the load refuses everybody else). Two ways in: accept a proposal of the turnovers
  // that are coming up (one button per proposal; its facts travel as hidden fields), or create one by hand: the track,
  // the outgoing person, a successor if there is one (optional: it can be named later) and the end of the term. The
  // people to pick from are the members of the units of the chosen track first, everybody else the install knows after
  // them. What happens on submit is the page's create action; this page decides nothing.
  let { data, form }: { data: PageData; form?: ActionData } = $props()

  const heading = $derived($t('handover.event.new.title'))
  const failed = $derived((form as { action?: string; error?: string } | null) ?? null)
  let trackId = $state('')
  const units = $derived(new Set(data.tracks.find((t) => t.id === trackId)?.unitIds ?? []))
  const members = $derived(data.people.filter((p) => p.unitIds.some((u) => units.has(u))))
  const others = $derived(data.people.filter((p) => !p.unitIds.some((u) => units.has(u))))
  let busy = $state(false)
</script>

<PageTitle title={heading} />

<div class="page-head">
  <div>
    <p class="new-back"><a class="btn btn-sm new-link" href="/handover">{$t('handover.event.backList')}</a></p>
    <h1 class="page-title">{heading}</h1>
    <div class="page-sub">{$t('handover.event.new.intro')}</div>
  </div>
</div>

{#if failed?.error && failed.action === 'create'}
  <p class="new-error" role="alert">{errorLabel(failed.error)}</p>
{/if}

<h2 class="new-heading">{$t('handover.event.new.proposals')}</h2>
{#if data.proposalsUnavailable}
  <p class="new-note" role="status">{$t('handover.event.proposals.unavailable')}</p>
{:else if data.proposals.length === 0}
  <p class="new-note">{$t('handover.event.new.proposalsEmpty')}</p>
{:else}
  <ul class="new-list">
    {#each data.proposals as p (`${p.trackId}:${p.outgoing.userId}`)}
      <li class="new-card card">
        <p class="new-track">{p.trackName}</p>
        <p class="new-line">{$t('handover.event.new.proposalLine', { outgoing: p.outgoing.name, termEnd: formatDay(p.termEnd, $lang) })}</p>
        <p class="new-meta">{p.incoming ? $t('handover.event.new.proposalIncoming', { incoming: p.incoming.name }) : $t('handover.event.new.proposalNoIncoming')}</p>
        <form method="POST" action="?/create" use:enhance>
          <input type="hidden" name="trackId" value={p.trackId} />
          <input type="hidden" name="outgoingUserId" value={p.outgoing.userId} />
          <input type="hidden" name="outgoingName" value={p.outgoing.name} />
          {#if p.incoming}
            <input type="hidden" name="incomingUserId" value={p.incoming.userId} />
            <input type="hidden" name="incomingName" value={p.incoming.name} />
          {/if}
          <input type="hidden" name="termEnd" value={p.termEnd} />
          <button type="submit" class="btn btn-primary new-btn">{$t('handover.event.new.fromProposal')}</button>
        </form>
      </li>
    {/each}
  </ul>
{/if}

<h2 class="new-heading">{$t('handover.event.new.manual')}</h2>
{#if data.tracks.length === 0}
  <p class="new-note">{$t('handover.event.new.noTracks')}</p>
{:else}
  <form
    class="new-form"
    method="POST"
    action="?/create"
    use:enhance={() => {
      busy = true
      return async ({ update }) => {
        await update()
        busy = false
      }
    }}
  >
    <div class="new-field">
      <label class="new-label" for="new-track">{$t('handover.event.new.track')}</label>
      <select id="new-track" class="new-select" name="trackId" required bind:value={trackId}>
        <option value="">{$t('handover.event.new.choose')}</option>
        {#each data.tracks as track (track.id)}<option value={track.id}>{track.name}</option>{/each}
      </select>
    </div>
    <SignatoryPicker name="outgoingUserId" label={$t('handover.event.new.outgoing')} value="" {members} {others} allowNone={false} />
    <SignatoryPicker name="incomingUserId" label={$t('handover.event.new.incoming')} value="" {members} {others} />
    <div class="new-field">
      <label class="new-label" for="new-term">{$t('handover.event.new.termEnd')}</label>
      <input id="new-term" class="new-select" type="date" name="termEnd" />
    </div>
    <button type="submit" class="btn btn-primary new-btn" disabled={busy}>{$t('handover.event.new.create')}</button>
  </form>
{/if}

<style>
  .new-back {
    margin: 0 0 8px;
  }
  .new-link,
  .new-btn {
    min-height: var(--touch-target-min);
  }
  .new-heading {
    margin: 18px 0 8px;
    font-size: 16px;
    font-weight: 600;
  }
  .new-note {
    margin: 0;
    font-size: 14px;
    color: var(--ink-muted);
  }
  .new-error {
    margin: 0 0 12px;
    font-size: 13px;
    color: var(--danger, #b3261e);
  }
  .new-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 10px;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
  }
  .new-card {
    padding: 12px 14px;
    min-width: 0;
  }
  .new-track {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .new-line {
    margin: 4px 0 0;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .new-meta {
    margin: 2px 0 8px;
    font-size: 13px;
    color: var(--ink-2);
  }
  .new-form {
    display: flex;
    flex-direction: column;
    gap: 14px;
    max-width: 480px;
  }
  .new-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .new-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .new-select {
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
  .new-btn {
    align-self: flex-start;
  }
</style>
