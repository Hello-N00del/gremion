<script lang="ts">
  import { invalidateAll } from '$app/navigation'
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import AddSection from '$lib/components/handover/AddSection.svelte'
  import PlaybookSection from '$lib/components/handover/PlaybookSection.svelte'
  import { bindingLabel } from '$lib/handover/track-card'
  import type { PageData } from './$types'

  // One track: its name, what it applies to, and the playbook. Whether the person may edit is the load's answer
  // (the service's rule), not something decided here.
  let { data }: { data: PageData } = $props()
  const track = $derived(data.track)
</script>

<PageTitle title={track.name} />

<div class="page-head">
  <div>
    <p class="track-back"><a class="btn btn-sm handover-back" href="/handover">{$t('handover.track.back')}</a></p>
    <h1 class="page-title track-title">{track.name}</h1>
    {#if track.description}<div class="page-sub track-description">{track.description}</div>{/if}
  </div>
</div>

<p class="track-facts">
  {#if track.archived}<span class="track-fact">{$t('handover.track.archived')}</span>{/if}
  {#if track.countersignRequired}<span class="track-fact">{$t('handover.track.countersign')}</span>{/if}
  <span class="track-fact track-bound">
    {$t('handover.track.boundTo')}:
    {#if track.bindings.length === 0}
      {$t('handover.track.unbound')}
    {:else}
      {track.bindings.map((b) => bindingLabel(b, $t)).join(', ')}
    {/if}
  </span>
</p>

{#if track.archived}
  <p class="track-notice" role="status">{$t('handover.track.archivedNotice')}</p>
{:else if !data.canEdit}
  <p class="track-notice" role="status">{$t('handover.track.readOnly')}</p>
{/if}

<h2 class="track-heading">{$t('handover.track.playbook')}</h2>
{#if data.sections.length === 0}
  <p class="track-empty">{$t('handover.track.sectionsEmpty')}</p>
{:else}
  <div class="track-sections">
    {#each data.sections as section (section.id)}
      <PlaybookSection {section} trackId={track.id} canEdit={data.canEdit} admin={data.admin} />
    {/each}
  </div>
{/if}

{#if data.canEdit}
  <AddSection trackId={track.id} existing={data.sections.map((s) => s.sectionType)} oncreated={() => invalidateAll()} />
{/if}

<style>
  .track-back {
    margin: 0 0 8px;
  }
  .handover-back {
    min-height: var(--touch-target-min);
  }
  .track-title,
  .track-description {
    overflow-wrap: anywhere;
  }
  .track-facts {
    margin: 12px 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    font-size: 13px;
    color: var(--ink-2);
  }
  .track-bound {
    overflow-wrap: anywhere;
  }
  .track-notice {
    margin: 0 0 12px;
    padding: 8px 12px;
    font-size: 13px;
    color: var(--ink-2);
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .track-heading {
    margin: 16px 0 0;
    font-size: 16px;
    font-weight: 600;
  }
  .track-empty {
    font-size: 14px;
    color: var(--ink-muted);
  }
</style>
