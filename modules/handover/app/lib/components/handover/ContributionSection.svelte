<script lang="ts">
  import { enhance } from '$app/forms'
  import { t } from '$lib/i18n'
  import { sectionLabel, type SectionType } from '$lib/handover/meta'
  import type { SnapshotContribution } from '$lib/handover/snapshot-document'

  // What the modules contribute to the handover (open cards, open action items, upcoming dates, the folder of the unit):
  // one block per module section, with its items, or the reason there is none (the module is off, did not answer, or the
  // reader may not read its content). The outgoing person or an admin can ask the modules again (the refresh action).
  // The same block reads in the sealed snapshot, from the frozen answer. A module's link is shown only when it is a
  // path of this site.
  let {
    contributions,
    people,
    canRefresh,
  }: { contributions: readonly SnapshotContribution[]; people: Record<string, string>; canRefresh: boolean } = $props()

  const safeLink = (link: string | null): string | null => (link !== null && link.startsWith('/') && !link.startsWith('//') && !link.includes('\\') ? link : null)
  const moduleName = (id: string | null): string => (id === null ? '' : $t(`handover.track.module.${id}`))
  const typeName = (type: string | null): string => {
    if (type === null) return ''
    try {
      return sectionLabel(type as SectionType)
    } catch {
      return type
    }
  }
</script>

<section class="contrib" aria-labelledby="contrib-title">
  <h2 id="contrib-title" class="contrib-title">{$t('handover.event.contributions.heading')}</h2>

  {#if contributions.length === 0}
    <p class="contrib-note">{$t('handover.event.contributions.none')}</p>
  {/if}

  {#each contributions as c, ci (`${c.moduleId}:${c.sectionType}:${ci}`)}
    {@const link = safeLink(c.link)}
    <div class="contrib-block">
      <h3 class="contrib-head">{moduleName(c.moduleId)}: {typeName(c.sectionType)}</h3>
      {#if c.status === 'inactive' || c.status === 'unavailable'}
        <p class="contrib-note">{$t(`handover.event.contributions.status.${c.status}`)}</p>
      {:else if c.withheld}
        <p class="contrib-note">{$t('handover.event.contributions.withheld')}</p>
      {:else if c.items.length === 0}
        <p class="contrib-note">{$t('handover.event.contributions.empty')}</p>
      {:else}
        <ul class="contrib-list">
          {#each c.items as item, i (`${item.id}:${i}`)}
            <li class="contrib-item">
              <span class="contrib-item-title">{item.title ?? $t('handover.snapshot.redacted')}</span>
              {#if item.detail}<span class="contrib-detail"> | {item.detail}</span>{/if}
              {#if item.dueDate}<span class="contrib-meta"> | {$t('handover.event.contributions.due', { date: item.dueDate })}</span>{/if}
              {#if item.assignee}<span class="contrib-meta"> | {$t('handover.event.contributions.assignee', { name: people[item.assignee] ?? item.assignee })}</span>{/if}
            </li>
          {/each}
        </ul>
        {#if c.totalCount > c.items.length || c.truncated}
          <p class="contrib-note">{$t('handover.event.contributions.total', { count: c.totalCount })}</p>
        {/if}
        {#if c.truncated}<p class="contrib-note">{$t('handover.event.contributions.truncated')}</p>{/if}
      {/if}
      {#if link}<a class="btn btn-sm contrib-link" href={link}>{$t('handover.event.contributions.open')}</a>{/if}
    </div>
  {/each}

  {#if canRefresh}
    <form method="POST" action="?/refresh" use:enhance>
      <button type="submit" class="btn btn-sm contrib-btn">{$t('handover.event.refresh')}</button>
    </form>
  {/if}
</section>

<style>
  .contrib {
    min-width: 0;
  }
  .contrib-title {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 600;
  }
  .contrib-block {
    margin: 0 0 14px;
    min-width: 0;
  }
  .contrib-head {
    margin: 0 0 4px;
    font-size: 14px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .contrib-list {
    margin: 0;
    padding-left: 18px;
    font-size: 14px;
  }
  .contrib-item {
    overflow-wrap: anywhere;
  }
  .contrib-item-title {
    font-weight: 500;
  }
  .contrib-meta,
  .contrib-detail {
    color: var(--ink-2);
  }
  .contrib-note {
    margin: 4px 0 0;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .contrib-link,
  .contrib-btn {
    min-height: var(--touch-target-min);
    margin-top: 6px;
  }
</style>
