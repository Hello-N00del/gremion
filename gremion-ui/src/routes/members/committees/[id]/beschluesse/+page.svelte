<script lang="ts">
  import { currentIntlTag } from '$lib/i18n/format'
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import Pill from '$lib/components/pills/Pill.svelte'

  let { data }: { data: PageData } = $props()

  // F1-FIX-10-K / K2#5: the "CSV Export" button is gone. It requested
  // ?format=csv, which the API ignores (it answers JSON), so it saved JSON under
  // a .csv name and hid every failure. It returns together with a real text/csv
  // branch (escaping + formula-injection guard) in the API.

  const TYPE_LABELS: Record<string, string> = {
    beschluss: $t('members.resolution'),
    poll: $t('votes.poll'),
    election: $t('members.typeElection'),
  }
</script>

<PageTitle title={$t('members.resolutions2', { name: data.committee.name })} />

<div class="space-y-4">
  <div class="flex items-center justify-between">
    <h2 class="text-xl font-semibold">{$t('members.resolutionRegister')}</h2>
  </div>

  {#if data.entries.length === 0}
    <p class="text-ink-muted text-sm">{$t('members.noResolutionsYet')}</p>
  {:else}
    <div class="rounded-md border overflow-hidden">
      <table class="table-cards w-full text-sm">
        <thead class="bg-surface-2/50">
          <tr>
            <th class="px-3 py-2 text-left font-medium">{$t('members.no')}</th>
            <th class="px-3 py-2 text-left font-medium">{$t('members.type')}</th>
            <th class="px-3 py-2 text-left font-medium">{$t('members.resolution')}</th>
            <th class="px-3 py-2 text-left font-medium">{$t('members.date')}</th>
            <th class="px-3 py-2 text-left font-medium">{$t('members.result')}</th>
            <th class="px-3 py-2 text-left font-medium">{$t('members.link')}</th>
          </tr>
        </thead>
        <tbody class="divide-y">
          {#each data.entries as entry}
            <tr class="hover:bg-surface-2/30">
              <td class="px-3 py-2 font-mono text-xs" data-label={$t('members.no')}>{entry.global_nr ?? '—'}</td>
              <td class="px-3 py-2" data-label={$t('members.type')}>
                <Pill>{TYPE_LABELS[entry.type] ?? entry.type}</Pill>
              </td>
              <td class="px-3 py-2 max-w-sm truncate" data-label={$t('members.resolution')}>{entry.text}</td>
              <td class="px-3 py-2 whitespace-nowrap" data-label={$t('members.date')}>
                {entry.meeting_date ? new Date(entry.meeting_date).toLocaleDateString(currentIntlTag()) : '—'}
              </td>
              <td class="px-3 py-2" data-label={$t('members.result')}>
                {#if entry.untallied}
                  <!-- Nobody voted on it: the stored "rejected" is the rule engine's
                       placeholder, not a decision (flag set by the register API). -->
                  <span class="text-ink-muted">{$t('members.noVote')}</span>
                {:else if entry.result === 'passed'}
                  <span class="text-green-700 font-medium">{$t('members.adopted')}</span>
                {:else if entry.result === 'rejected'}
                  <span class="text-red-700">{$t('members.rejected')}</span>
                {:else}
                  <span class="text-ink-muted">{entry.result}</span>
                {/if}
              </td>
              <td class="px-3 py-2" data-label={$t('members.link')}>
                {#if entry.protocol_id}
                  <a href="/members/committees/{data.committeeId}/protokolle/{entry.protocol_id}"
                    class="text-accent hover:underline text-xs">{$t('members.minutes')}</a>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>
