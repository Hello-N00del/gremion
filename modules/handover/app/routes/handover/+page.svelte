<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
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

<TrackList tracks={data.tracks} admin={data.admin} />
