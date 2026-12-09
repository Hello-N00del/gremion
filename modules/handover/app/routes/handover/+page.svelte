<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'

  // Placeholder: the track list replaces this page.
  let { data }: { data: PageData } = $props()
</script>

<PageTitle title={$t('handover.common.title')} />

<div class="page-head">
  <div>
    <h1 class="page-title">{$t('handover.common.title')}</h1>
    <div class="page-sub">{$t('handover.common.intro')}</div>
  </div>
</div>

<p class="handover-scope">
  {#if data.admin}
    {$t('handover.common.scopeAdmin')}
  {:else}
    {$t('handover.common.scopeUnits', { count: data.unitCount })}
  {/if}
</p>
<p class="handover-soon">{$t('handover.common.comingSoon')}</p>
