<script lang="ts">
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { renderSafeMarkdown } from '$lib/safe-markdown'
  import { lang, t } from '$lib/i18n'

  let { data }: { data: PageData } = $props()
</script>

<PageTitle title="Verzeichnis von Verarbeitungstätigkeiten" />
<svelte:head>
  <style>
    @media print {
      body { font-size: 11pt; }
      .no-print { display: none; }
    }
  </style>
</svelte:head>

<div class="mx-auto max-w-3xl px-8 py-10">
  <div class="no-print mb-6 flex flex-wrap items-center gap-4">
    <!-- the document is German; its two controls are in the person's language -->
    <button
      lang={$lang}
      onclick={() => window.print()}
      class="rounded-md bg-accent px-4 py-2 text-sm font-medium text-paper hover:bg-accent/90"
    >
      {$t('compliance.print.save')}
    </button>
    <a href="/settings/compliance" lang={$lang} class="text-sm text-ink-muted hover:underline">{$t('compliance.print.back')}</a>
  </div>

  <!-- eslint-disable-next-line svelte/no-at-html-tags — renderSafeMarkdown escapes the whole source -->
  <div class="text-sm leading-relaxed">{@html renderSafeMarkdown(data.document)}</div>
</div>
