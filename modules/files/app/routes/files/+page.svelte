<script lang="ts">
  import { lang, t } from '$lib/i18n'
  import { formatNumber } from '$lib/i18n/format'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { Role } from '$lib/auth'
  import FileBrowser from '$lib/components/files/FileBrowser.svelte'
  import FileWorkspaceSidebar from '$lib/components/files/FileWorkspaceSidebar.svelte'
  import Icon from '$lib/components/ui/Icon.svelte'

  let { data }: { data: PageData } = $props()

  const readonly = $derived(data.user?.roles?.length === 1 && data.user.roles[0] === Role.Guest)

  let workspaces = $derived(data.workspaces ?? [])
  // the address of a unit's folder is its id: the breadcrumb names it by the unit
  const rootLabels = $derived(Object.fromEntries(workspaces.map((w) => [w.rootPath, w.label])))

  // Active workspace (a folder's path) drives the FileBrowser rootPath. '' = the Nextcloud root
  // ("Alle Dateien"). Selecting a committee scopes into its provisioned folder,
  // which is addressed by the unit id (the server finds its mount point on Nextcloud). A unit the member has
  // no access to is listed too: selecting it shows the browser's no-access state, read off Nextcloud's answer.
  // initialWorkspace (#157) is the loader-resolved folder path for a `?ou=` deep-link
  // from the Gremien detail panel; absent a deep-link it is '' ("Alle Dateien").
  let activeWorkspace = $state(data.initialWorkspace ?? '')

  // 1024 steps, as the sizes in the file list are
  const gigabytes = (bytes: number, digits: number) => `${formatNumber(bytes / 1024 ** 3, $lang, digits)} GB`
</script>

<PageTitle title={$t('nav.item.documents')} />

<div class="files-page">
  <div class="page-head">
    <div>
      <div class="eyebrow">{$t('files.kicker')}</div>
      <!-- One name for the area: the rail entry, this title and the first crumb of the browser all say "Dokumente". -->
      <h1 class="page-title">{$t('nav.item.documents')}</h1>
      <!-- administrators only: the loader answers null to everybody else, and streams the figure in -->
      {#if data.storage}
        {#await data.storage then storage}
          <p class="storage-line">
            {#if storage.usedBytes === null}
              {$t('files.storageUnknown')}
            {:else}
              {$t('files.storageUsed', { used: gigabytes(storage.usedBytes, 1), limit: gigabytes(storage.limitBytes, 0) })}
              {#if storage.personalFoldersMissing}{$t('files.storagePersonalMissing')}{/if}
              {#if storage.groupFoldersMissing}{$t('files.storageFoldersMissing')}{/if}
            {/if}
          </p>
        {/await}
      {/if}
    </div>
  </div>

  <!-- Editing happens in the online editor (opened from the file row's "Öffnen" action → /files/edit/...).
       The card says so in the member's words: no product names on this page. -->
  <div class="handoff-card">
    <div class="handoff-icon"><Icon name="edit" size={26} /></div>
    <div>
      <div class="handoff-title">{$t('files.editTogetherTitle')}</div>
      <div class="handoff-sub">
        {$t('files.editTogetherBody')}
      </div>
    </div>
  </div>

  <div class="files-body">
    <FileWorkspaceSidebar
      {workspaces}
      active={activeWorkspace}
      onSelect={(id) => (activeWorkspace = id)}
    />
    <div class="files-browser">
      <FileBrowser rootPath={activeWorkspace} {readonly} {rootLabels} />
    </div>
  </div>
</div>

<style>
  /* page-head + handoff-card ported from the bundle (web/tokens.css). Generic
     primitives come from app.css; values resolve to design tokens so .dark
     auto-switches. */
  .files-page {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .files-body {
    display: grid;
    grid-template-columns: 240px 1fr;
    gap: 20px;
    align-items: start;
  }
  .files-browser {
    min-width: 0;
  }
  @media (max-width: 760px) {
    .files-body {
      grid-template-columns: 1fr;
    }
  }
  .page-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 20px;
  }
  .page-title {
    font-family: var(--font-display);
    font-size: 30px;
    font-weight: 500;
    letter-spacing: -0.015em;
    line-height: 1.1;
  }

  .storage-line {
    font-size: 12.5px;
    color: var(--ink-muted);
    margin-top: 4px;
  }

  .handoff-card {
    background: linear-gradient(135deg, var(--surface) 0%, var(--surface-2) 100%);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    padding: 20px 22px;
    display: grid;
    grid-template-columns: 56px 1fr;
    gap: 18px;
    align-items: center;
  }
  .handoff-icon {
    width: 56px;
    height: 56px;
    border-radius: var(--r-md);
    background: var(--ink);
    color: var(--paper);
    display: grid;
    place-items: center;
  }
  :global(.dark) .handoff-icon {
    color: #0e0f10;
  }
  .handoff-title {
    font-family: var(--font-display);
    font-size: 16px;
    font-weight: 600;
  }
  .handoff-sub {
    font-size: 12.5px;
    color: var(--ink-muted);
    margin-top: 4px;
    max-width: 520px;
    line-height: 1.5;
  }
</style>
