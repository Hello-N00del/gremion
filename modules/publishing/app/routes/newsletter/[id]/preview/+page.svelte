<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  let { data }: { data: PageData } = $props()
</script>

<PageTitle title={$t('content.newsletterPreview')} />

<div class="nl-page p-6 max-w-3xl mx-auto">
  <!-- eslint-disable-next-line svelte/no-at-html-tags -->
  {@html data.html}
</div>

<style>
  /* The page takes its width from its content in the app shell: never more than the column gives. */
  .nl-page { max-width: min(48rem, 100%); }
</style>
