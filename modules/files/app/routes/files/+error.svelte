<script lang="ts">
  import { page } from '$app/state'
  import Icon from '$lib/components/ui/Icon.svelte'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import { FOLDER_GONE } from '$lib/files/folder-gone'
  import { lang, t } from '$lib/i18n'
  // Everything but "this folder is not there" is the app's own error page (module switched off, 403, 500 ...).
  import AppError from '../+error.svelte'

  const folderGone = $derived(page.status === 404 && page.error?.message === FOLDER_GONE)
</script>

{#if folderGone}
  <PageTitle title="404" />
  <div class="error-page">
    <div class="error-card">
      <div class="error-status" aria-hidden="true">404</div>
      <h1 class="display error-heading" lang={$lang}>{$t('files.notFoundTitle')}</h1>
      <div class="error-actions" lang={$lang}>
        <a href="/files" class="btn btn-primary">
          <Icon name="folder" size={14} /> {$t('files.backToFiles')}
        </a>
      </div>
    </div>
  </div>
{:else}
  <AppError />
{/if}

<style>
  /* The same card as the app's error page (routes/+error.svelte), values from the shared tokens. */
  .error-page {
    display: flex;
    justify-content: center;
    padding: 80px 20px;
  }
  .error-card {
    width: 100%;
    max-width: 460px;
    text-align: center;
  }
  .error-status {
    font-family: var(--font-display);
    font-size: 84px;
    font-weight: 600;
    line-height: 1;
    letter-spacing: -0.04em;
    color: var(--ink-faint);
  }
  .error-heading {
    font-size: 22px;
    font-weight: 600;
    letter-spacing: -0.02em;
    margin-top: 14px;
  }
  .error-actions {
    display: flex;
    gap: 10px;
    justify-content: center;
    margin-top: 22px;
  }
</style>
