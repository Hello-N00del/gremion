<script lang="ts">
  import { t } from '$lib/i18n'
  import { currentIntlTag } from '$lib/i18n/format'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'

  let { data }: { data: PageData } = $props()

  const fmt = new Intl.DateTimeFormat(currentIntlTag(), { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Berlin' })
  const ORIGIN: Record<string, string> = { panel: $t('settings.operatorInterface'), host: $t('settings.hostEmergencyAccess') }
</script>

<PageTitle title={$t('settings.operatorAccessLog')} />

<div class="mx-auto max-w-5xl px-4 py-8 sm:px-8">
  <a href="/settings/datenschutz" class="text-sm text-ink-muted hover:underline">{$t('settings.backSettings')}</a>
  <h1 class="mt-3 text-xl font-semibold">{$t('settings.operatorAccessLog')}</h1>
  <p class="mt-2 text-sm text-ink-muted">
    {$t('settings.everyAccessByOperator')}
  </p>

  {#if data.problem}
    <p class="mt-6 rounded-md border border-line p-4 text-sm" role="alert">{data.problem}</p>
  {:else if data.records.length === 0}
    <p class="mt-6 text-sm text-ink-muted" data-testid="zugriffsprotokoll-leer">
      {data.paged
        ? $t('settings.noFurtherAccessLogged')
        : $t('settings.noAccessByOperator')}
    </p>
  {:else}
    {#if data.older || data.paged}
      <p class="mt-6 text-sm text-ink-muted" data-testid="zugriffsprotokoll-seite">
        {data.paged ? $t('settings.showingUpEntriesBefore', { limit: data.limit }) : $t('settings.showingLatestEntries', { limit: data.limit })}
      </p>
    {/if}
    <div class="mt-6 overflow-x-auto">
      <table class="table-cards w-full text-left text-sm" data-testid="zugriffsprotokoll">
        <thead>
          <tr class="border-b border-line">
            <th class="py-2 pr-4 font-medium">{$t('settings.when')}</th>
            <th class="py-2 pr-4 font-medium">{$t('settings.who')}</th>
            <th class="py-2 pr-4 font-medium">{$t('settings.about')}</th>
            <th class="py-2 pr-4 font-medium">{$t('settings.what')}</th>
            <th class="py-2 font-medium">{$t('settings.why')}</th>
          </tr>
        </thead>
        <tbody>
          {#each data.records as r (r.id)}
            <tr class="border-b border-line align-top">
              <td class="py-2 pr-4 whitespace-nowrap" data-label={$t('settings.when')}>{fmt.format(new Date(r.at))}</td>
              <td class="py-2 pr-4 font-mono text-xs" data-label={$t('settings.who')}>{r.actor}</td>
              <td class="py-2 pr-4" data-label={$t('settings.about')}>{ORIGIN[r.origin] ?? r.origin}</td>
              <td class="py-2 pr-4" data-label={$t('settings.what')}>{r.what}</td>
              <td class="py-2" data-label={$t('settings.why')}>{r.why}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <nav class="mt-4 flex gap-4 text-sm" aria-label={$t('settings.pagesAccessLog')}>
      {#if data.paged}
        <a href="/settings/zugriffsprotokoll" class="hover:underline">{$t('settings.latestEntries')}</a>
      {/if}
      {#if data.older}
        <a href={`/settings/zugriffsprotokoll?before=${encodeURIComponent(data.older)}`} class="hover:underline" data-testid="zugriffsprotokoll-aeltere">{$t('settings.olderEntries')}</a>
      {/if}
    </nav>
  {/if}
</div>
