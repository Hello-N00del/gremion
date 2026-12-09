<script lang="ts">
  import { t } from '$lib/i18n'
  import { bindingLabel, type TrackCard } from '$lib/handover/track-card'

  // One track in the list: a single link to its page with the name, the offices it applies to and a few marks.
  let { track }: { track: TrackCard } = $props()
</script>

<a class="track-card card" href="/handover/tracks/{track.id}">
  <h2 class="track-name">{track.name}</h2>
  {#if track.archived || track.countersignRequired}
    <p class="track-marks">
      {#if track.archived}<span class="track-mark">{$t('handover.track.archived')}</span>{/if}
      {#if track.countersignRequired}<span class="track-mark">{$t('handover.track.countersign')}</span>{/if}
    </p>
  {/if}
  {#if track.description}<p class="track-description">{track.description}</p>{/if}
  <p class="track-bound">
    <span class="track-bound-label">{$t('handover.track.boundTo')}</span>
    {#if track.bindings.length === 0}
      <span>{$t('handover.track.unbound')}</span>
    {:else}
      {#each track.bindings as b (b.id)}
        <span class="track-binding">{bindingLabel(b, $t)}</span>
      {/each}
    {/if}
  </p>
  {#if track.modules.length > 0}
    <p class="track-meta">{$t('handover.track.contributions', { count: track.modules.length })}</p>
  {/if}
</a>

<style>
  .track-card {
    display: block;
    box-sizing: border-box;
    min-width: 0;
    min-height: var(--touch-target-min);
    padding: 14px 16px;
    color: inherit;
    text-decoration: none;
  }
  .track-card:hover {
    background: var(--surface-2);
  }
  .track-name {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .track-marks {
    margin: 6px 0 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .track-mark {
    padding: 2px 8px;
    font-size: 12px;
    color: var(--ink-2);
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .track-description {
    margin: 6px 0 0;
    font-size: 13px;
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
  .track-bound {
    margin: 8px 0 0;
    display: flex;
    flex-wrap: wrap;
    gap: 4px 8px;
    font-size: 13px;
  }
  .track-bound-label {
    color: var(--ink-muted);
  }
  .track-binding {
    overflow-wrap: anywhere;
  }
  .track-meta {
    margin: 6px 0 0;
    font-size: 12px;
    color: var(--ink-muted);
  }
</style>
