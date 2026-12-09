<script lang="ts">
  import { lang, t } from '$lib/i18n'
  import { formatDay } from '$lib/handover/format'
  import { isHandoverState, stateLabel } from '$lib/handover/meta'
  import type { TermScreen } from '$lib/handover/screens'

  // The end-of-term overview: every handover whose term ends in the chosen period, with its state, each linking to its
  // page (a signed one also to its sealed snapshot). It is a VIEW: the only form reads the period (GET) and nothing here
  // changes anything. The period is the load's answer; a period it could not use is shown without a filter, and says so.
  let { screen }: { screen: TermScreen } = $props()
</script>

<form class="term-filter" method="GET">
  <div class="term-field">
    <label class="term-label" for="term-from">{$t('handover.term.from')}</label>
    <input id="term-from" class="term-input" type="date" name="from" value={screen.from} />
  </div>
  <div class="term-field">
    <label class="term-label" for="term-to">{$t('handover.term.to')}</label>
    <input id="term-to" class="term-input" type="date" name="to" value={screen.to} />
  </div>
  <button type="submit" class="btn term-btn">{$t('handover.term.show')}</button>
</form>

{#if screen.badRange}
  <p class="term-notice" role="status">{$t('handover.term.badRange')}</p>
{/if}

{#if screen.events.length === 0}
  <p class="term-empty">{$t('handover.term.empty')}</p>
{:else}
  <p class="term-count">{$t('handover.term.counts', { count: screen.events.length })}</p>
  <ul class="term-list" aria-label={$t('handover.term.listAria')}>
    {#each screen.events as e (e.id)}
      <li class="term-item card">
        <p class="term-track">{e.trackName}</p>
        <p class="term-people">{e.outgoingName}{#if e.incomingName} → {e.incomingName}{/if}</p>
        {#if !e.incomingName}<p class="term-meta">{$t('handover.event.noIncoming')}</p>{/if}
        <p class="term-meta">{$t('handover.common.termEnd')}: {e.termEnd ? formatDay(e.termEnd, $lang) : $t('handover.common.noDate')}</p>
        <p class="term-state">{isHandoverState(e.state) ? stateLabel(e.state) : e.state}</p>
        <p class="term-links">
          <a class="btn btn-sm term-link" href="/handover/events/{e.id}">{$t('handover.term.open')}</a>
          {#if e.snapshotId}<a class="btn btn-sm term-link" href="/handover/snapshots/{e.snapshotId}">{$t('handover.snapshot.title')}</a>{/if}
        </p>
      </li>
    {/each}
  </ul>
{/if}

<style>
  .term-filter {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 12px;
    margin: 0 0 12px;
  }
  .term-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .term-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .term-input {
    box-sizing: border-box;
    min-height: var(--touch-target-min);
    padding: 8px 10px;
    font-size: 16px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--surface);
    color: inherit;
  }
  .term-btn,
  .term-link {
    min-height: var(--touch-target-min);
  }
  .term-notice {
    margin: 0 0 12px;
    padding: 8px 12px;
    font-size: 13px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .term-empty,
  .term-count {
    margin: 0 0 8px;
    font-size: 14px;
    color: var(--ink-muted);
  }
  .term-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 10px;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr));
  }
  .term-item {
    padding: 12px 14px;
    min-width: 0;
  }
  .term-track {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .term-people {
    margin: 4px 0 0;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .term-meta {
    margin: 2px 0 0;
    font-size: 13px;
    color: var(--ink-2);
  }
  .term-state {
    margin: 6px 0 0;
    font-size: 13px;
    font-weight: 600;
  }
  .term-links {
    margin: 8px 0 0;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
