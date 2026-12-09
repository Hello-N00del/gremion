<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import TermOverview from '$lib/components/handover/TermOverview.svelte'
  import type { PageData } from './$types'

  let { data }: { data: PageData } = $props()
  const heading = $derived($t('handover.term.title'))
</script>

<PageTitle title={heading} />

<div class="page-head">
  <div>
    <p class="term-back"><a class="btn btn-sm term-link" href="/handover">{$t('handover.event.backList')}</a></p>
    <h1 class="page-title">{heading}</h1>
    <div class="page-sub">{$t('handover.term.intro')}</div>
  </div>
</div>

<TermOverview screen={data} />

<style>
  .term-back {
    margin: 0 0 8px;
  }
  .term-link {
    min-height: var(--touch-target-min);
  }
</style>
