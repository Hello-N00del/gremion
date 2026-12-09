<script lang="ts">
  import { t } from '$lib/i18n'
  import type { TrackCard as TrackCardData } from '$lib/handover/track-card'
  import TrackCard from './TrackCard.svelte'

  // The tracks the person may see, as cards. An empty list says what to do about it (the administration creates a
  // playbook for the office; for the admin: where). The admin link is for the install admin only: the admin page
  // refuses everyone else on its own, so hiding the link is courtesy, not the guard.
  let { tracks, admin }: { tracks: readonly TrackCardData[]; admin: boolean } = $props()
</script>

{#if admin}
  <p class="track-tools">
    <a class="btn handover-link" href="/handover/admin">{$t('handover.track.manage')}</a>
  </p>
{/if}

{#if tracks.length === 0}
  <p class="track-empty">{admin ? $t('handover.track.emptyAdmin') : $t('handover.track.empty')}</p>
{:else}
  <ul class="track-list" aria-label={$t('handover.track.listAria')}>
    {#each tracks as track (track.id)}
      <li class="track-item"><TrackCard {track} /></li>
    {/each}
  </ul>
{/if}

<style>
  .track-tools {
    margin: 0 0 12px;
  }
  .handover-link {
    min-height: var(--touch-target-min);
  }
  .track-empty {
    margin: 0;
    font-size: 14px;
    color: var(--ink-muted);
  }
  .track-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 12px;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr));
  }
  .track-item {
    min-width: 0;
  }
</style>
