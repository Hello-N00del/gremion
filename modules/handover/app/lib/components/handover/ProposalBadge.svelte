<script lang="ts">
  import { t } from '$lib/i18n'

  // The turnovers that are coming up, for the install admin only: a link to the start screen, with the number of
  // proposals as a badge. Nobody else sees anything (the start screen refuses a non-admin on its own; hiding this is
  // courtesy, not the guard). A count of null means the proposals could not be read: that is said, never shown as none.
  let { admin, count }: { admin: boolean; count: number | null } = $props()
</script>

{#if admin}
  <p class="proposal">
    <a class="btn btn-primary proposal-link" href="/handover/events/new">{$t('handover.event.proposals.start')}</a>
    {#if count !== null && count > 0}
      <span class="proposal-badge">{$t('handover.event.proposals.badge', { count })}</span>
    {/if}
  </p>
  {#if count === null}
    <p class="proposal-note" role="status">{$t('handover.event.proposals.unavailable')}</p>
  {/if}
{/if}

<style>
  .proposal {
    margin: 0 0 12px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
  }
  .proposal-link {
    min-height: var(--touch-target-min);
  }
  .proposal-badge {
    padding: 2px 10px;
    font-size: 13px;
    font-weight: 600;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 999px;
  }
  .proposal-note {
    margin: 0 0 12px;
    font-size: 13px;
    color: var(--ink-muted);
  }
</style>
