<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { ActionData, PageData } from './$types'

  export let data: PageData
  export let form: ActionData

  // K5#19: the GET only shows a confirmation; the POST below consumes the token.
  $: status = form?.status ?? data.status
</script>

<PageTitle title={$t('content.unsubscribeFromDistributionList')} />

<div class="flex min-h-screen items-center justify-center p-8">
  <div class="max-w-md w-full rounded-lg border p-8 text-center">
    {#if status === 'confirm'}
      <h1 class="text-2xl font-semibold mb-4">{$t('content.unsubscribeFromDistributionList2')}</h1>
      <p class="text-ink-muted mb-6">{$t('content.confirmDoNotWant')}</p>
      <form method="POST">
        <input type="hidden" name="token" value={data.token} />
        <button type="submit" class="rounded-md border px-4 py-2 font-medium">{$t('content.unsubscribe')}</button>
      </form>
    {:else if status === 'ok'}
      <h1 class="text-2xl font-semibold mb-4">{$t('content.successfullyUnsubscribed')}</h1>
      <p class="text-ink-muted">{$t('content.willNotReceiveAny')}</p>
    {:else if status === 'expired'}
      <h1 class="text-2xl font-semibold mb-4">{$t('content.linkExpired')}</h1>
      <p class="text-ink-muted">{$t('content.unsubscribeLinkHasExpired')}</p>
    {:else}
      <h1 class="text-2xl font-semibold mb-4">{$t('content.invalidLink')}</h1>
      <p class="text-ink-muted">{$t('content.unsubscribeLinkInvalidHas')}</p>
    {/if}
  </div>
</div>
