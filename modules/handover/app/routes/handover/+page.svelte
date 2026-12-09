<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import ProposalBadge from '$lib/components/handover/ProposalBadge.svelte'
  import TrackList from '$lib/components/handover/TrackList.svelte'
  import type { PageData } from './$types'

  let { data }: { data: PageData } = $props()
</script>

<PageTitle title={$t('handover.common.title')} />

<div class="page-head">
  <div>
    <h1 class="page-title">{$t('handover.common.title')}</h1>
    <div class="page-sub">{$t('handover.track.listIntro')}</div>
  </div>
</div>

<ProposalBadge admin={data.admin} count={data.proposals} />

<p class="handover-term"><a class="btn handover-term-link" href="/handover/term">{$t('handover.term.link')}</a></p>

<TrackList tracks={data.tracks} admin={data.admin} />

<style>
  .handover-term {
    margin: 0 0 12px;
  }
  .handover-term-link {
    min-height: var(--touch-target-min);
  }
</style>
