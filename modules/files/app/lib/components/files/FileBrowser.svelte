<script lang="ts">
  import { Alert } from '$lib/components/ui/alert'
  import { Button } from '$lib/components/ui/button'
  import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '$lib/components/ui/dialog'
  import { Input } from '$lib/components/ui/input'
  import Icon from '$lib/components/ui/Icon.svelte'
  import type { DavEntry } from '$lib/server/files/nextcloud-client'
  import { goto } from '$app/navigation'
  import { isEditableFile, isViewableFile } from '$lib/files/editable-types'
  import { editorTabHref } from '$lib/files/editor-close'
  import { isUploadTooLarge } from '$lib/files/upload-limit'
  import { folderNameProblem, type FolderNameProblem } from '$lib/files/folder-name'
  import { isUnitSegment } from '$lib/files/mount-label'
  import { lang, t } from '$lib/i18n'

  interface Props {
    /** The address of the folder shown: a unit's folder is its unit id, then the path below it. */
    rootPath: string
    readonly: boolean
    /** Unit id -> the unit's plain name, for the breadcrumb: the address of a unit's folder is its id. */
    rootLabels?: Record<string, string>
  }

  let { rootPath, readonly, rootLabels = {} }: Props = $props()

  let entries = $state<DavEntry[]>([])
  let loading = $state(false)
  let loadError = $state<string | null>(null)
  // #194: set when the API reports the user has no Nextcloud account (guest).
  // Rendered as a calm "kein Dokumentenzugriff" empty state, not an error banner.
  let noAccess = $state(false)
  // Name of the file whose single PUT is in flight (a large file can take minutes).
  let uploadingName = $state<string | null>(null)

  let showNewFolderDialog = $state(false)
  let newFolderName = $state('')
  // Why the dialog did not create the folder (a refused name, or the server's refusal); shown inside the dialog.
  let folderError = $state<string | null>(null)
  let showDeleteDialog = $state(false)
  let deleteTarget = $state<DavEntry | null>(null)
  let renamingHref = $state<string | null>(null)
  let renameValue = $state('')

  async function loadEntries() {
    loading = true
    loadError = null
    noAccess = false
    try {
      const url = '/api/files/' + rootPath.replace(/^\/+/, '')
      const res = await fetch(url)
      if (res.status === 401) {
        // Session expired or Keycloak token refresh failed. The API now
        // returns 401 JSON (not an HTML login redirect), so bounce the user
        // through login and back rather than showing a dead error.
        goto('/auth/login?callbackUrl=' + encodeURIComponent('/files' + (rootPath ? '/' + rootPath.replace(/^\/+/, '') : '')))
        return
      }

      // Read the body as text first so a non-JSON response (#161: Nextcloud
      // returned an HTML login/error page where JSON was expected, surfaced by
      // the edge proxy as "<!DOCTYPE …") becomes a clean error state instead of
      // an uncaught "Unexpected token '<'" from res.json().
      const raw = await res.text()
      const looksHtml = /^\s*</.test(raw)
      const contentType = res.headers.get('content-type') ?? ''
      if (looksHtml || !contentType.includes('application/json')) {
        // Client-side diagnostic for the "<!DOCTYPE-instead-of-JSON" path (#161).
        // Pairs with the server `[files:nc-bearer-drop]` log so a real occurrence
        // can be correlated from both ends.
        // eslint-disable-next-line no-console
        console.error('[FileBrowser] non-JSON response from /api/files', {
          status: res.status,
          contentType,
          bodySnippet: raw.slice(0, 200),
        })
        loadError = $t('files.loadFailed')
        return
      }

      const json = JSON.parse(raw)
      // #194: guests have no Nextcloud account — render a calm no-access state.
      if (json.reason === 'no_document_access' || (res.status === 403 && json.error === 'no_document_access')) {
        noAccess = true
        return
      }
      if (!json.success) {
        // Typed server failure (e.g. nextcloud_unavailable, #161) → retry state.
        loadError = json.reason === 'nextcloud_unavailable'
          ? $t('files.loadFailed')
          : (json.error ?? `HTTP ${res.status}`)
        return
      }
      // The server names a unit's folder by the unit and addresses it by the unit id: nothing to translate here.
      entries = (json.files as Array<{path: string; name: string; is_dir: boolean; etag: string; size: number; last_modified: string}>).map((f) => ({
        href: f.path,
        displayName: f.name,
        isCollection: f.is_dir,
        etag: f.etag || null,
        contentLength: f.size,
        lastModified: f.last_modified,
        contentType: null,
      }))
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[FileBrowser] loadEntries failed', e)
      loadError = e instanceof Error ? e.message : $t('files.loadFailed')
    } finally {
      loading = false
    }
  }

  $effect(() => {
    void loadEntries()
  })

  function navigate(path: string) {
    goto('/files' + (path ? '/' + path.replace(/^\/+/, '') : ''))
  }

  function breadcrumbs(): { label: string; path: string }[] {
    const parts = rootPath.split('/').filter(Boolean)
    const crumbs: { label: string; path: string }[] = [{ label: $t('nav.files'), path: '' }]
    let accumulated = ''
    for (const p of parts) {
      // the first segment can be a unit's id: shown by the unit's name, navigated by its address
      const label = accumulated === '' ? (rootLabels[p] ?? p) : p
      accumulated = accumulated ? accumulated + '/' + p : p
      crumbs.push({ label, path: accumulated })
    }
    return crumbs
  }

  /** The top level of a unit's folder follows the unit's name: it is renamed and removed with the unit, not here. */
  function isUnitFolder(entry: DavEntry): boolean {
    return entry.isCollection && isUnitSegment(entry.href)
  }

  function formatSize(bytes: number | null): string {
    if (bytes === null) return '—'
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
    return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
  }

  function formatDate(raw: string): string {
    if (!raw) return '—'
    try {
      return new Intl.DateTimeFormat('de-DE', {
        dateStyle: 'short',
        timeStyle: 'short'
      }).format(new Date(raw))
    } catch {
      return raw
    }
  }

  async function handleFileInput(event: Event) {
    const input = event.target as HTMLInputElement
    const files = Array.from(input.files ?? [])
    loadError = null
    // Every file goes through the single PUT (the chunk route /api/files/upload-chunk is
    // unused). The app container caps the body at 100 MiB, so a larger file is refused here
    // with a clear message instead of a 413. The whole selection is checked before the first
    // PUT, so a batch is never half uploaded, and the message names the files.
    const tooLarge = files.filter((f) => isUploadTooLarge(f.size))
    if (tooLarge.length > 0) {
      loadError = `${tooLarge.map((f) => f.name).join(', ')}: ${$t('files.uploadTooLarge')}`
      input.value = ''
      return
    }
    try {
      for (const file of files) {
        const filename = file.name
        const targetPath = (rootPath ? rootPath + '/' : '') + filename

        uploadingName = filename
        // Each segment is encoded: a raw # or ? in a name would end the URL path there, and the
        // PUT would store the file under the truncated name and still answer 200.
        const res = await fetch('/api/files/' + targetPath.split('/').map(encodeURIComponent).join('/'), {
          method: 'PUT',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file
        })
        if (!res.ok) {
          // Surface the failure and stop — a silent PUT failure would just leave the
          // file missing from the list with no feedback.
          loadError = $t('files.uploadFailed')
          break
        }
        await loadEntries()
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[FileBrowser] upload failed', e)
      loadError = $t('files.uploadFailed')
    } finally {
      uploadingName = null
      input.value = ''
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return
    const res = await fetch('/api/files/' + deleteTarget.href.replace(/^\/+/, ''), {
      method: 'DELETE'
    })
    if (res.ok) {
      entries = entries.filter((e) => e.href !== deleteTarget?.href)
    }
    showDeleteDialog = false
    deleteTarget = null
  }

  async function handleRename(entry: DavEntry) {
    if (!renameValue || renameValue === entry.displayName) {
      renamingHref = null
      return
    }
    // G-021b: send the full path (current dir + new basename) as the
    // rename destination. The server runs `buildWebdavPath(uname, destination)`
    // which treats `destination` as a path relative to the user's webdav
    // root. Sending just the basename would move the file to that root.
    // Pattern mirrors createFolder() above.
    const destination = (rootPath ? rootPath + '/' : '') + renameValue
    const res = await fetch('/api/files/' + entry.href.replace(/^\/+/, ''), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'rename', destination })
    })
    if (res.ok) await loadEntries()
    renamingHref = null
  }

  const FOLDER_PROBLEM_KEY: Record<FolderNameProblem, string> = {
    empty: 'files.folderNameEmpty',
    separator: 'files.folderNameSeparator',
    dots: 'files.folderNameDots',
    characters: 'files.folderNameCharacters'
  }

  function openNewFolderDialog() {
    newFolderName = ''
    folderError = null
    showNewFolderDialog = true
  }

  function closeNewFolderDialog() {
    showNewFolderDialog = false
    folderError = null
  }

  async function createFolder() {
    // A refused name stays in the dialog with its reason; the API would refuse it and create nothing too,
    // but the dialog used to close with no word about why.
    const problem = folderNameProblem(newFolderName)
    if (problem) {
      folderError = $t(FOLDER_PROBLEM_KEY[problem])
      return
    }
    const folderPath = (rootPath ? rootPath + '/' : '') + newFolderName
    try {
      // Each segment is encoded, as for an upload: a raw # or ? in the name would end the URL path there.
      const res = await fetch('/api/files/' + folderPath.split('/').map(encodeURIComponent).join('/') + '?mkdir=true', { method: 'PUT' })
      if (!res.ok) {
        folderError = $t('files.folderCreateFailed')
        return
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[FileBrowser] createFolder failed', e)
      folderError = $t('files.folderCreateFailed')
      return
    }
    closeNewFolderDialog()
    newFolderName = ''
    await loadEntries()
  }
</script>

<!-- WCAG 3.1.2: the page is declared German while the chrome renders in the person's language. File and
     folder names are the user's own text (language unknown), so they carry lang="". -->
<div class="fb-wrap" lang={$lang}>
  <!-- Breadcrumb -->
  <nav class="fb-breadcrumb">
    {#each breadcrumbs() as crumb, i (crumb.path)}
      {#if i > 0}<span class="fb-crumb-sep">/</span>{/if}
      <button class="fb-crumb" lang={i === 0 ? undefined : ''} onclick={() => navigate(crumb.path)}>{crumb.label}</button>
    {/each}
  </nav>

  <!-- Toolbar -->
  {#if !readonly}
    <div class="fb-toolbar">
      <label class="btn btn-sm fb-upload-label">
        <Icon name="upload" size={14} />
        {$t('files.upload')}
        <input type="file" multiple class="fb-file-input" disabled={uploadingName !== null} onchange={handleFileInput} />
      </label>
      <button class="btn btn-primary btn-sm" onclick={openNewFolderDialog}>
        <Icon name="plus" size={14} />
        {$t('files.newFolder')}
      </button>
    </div>
  {/if}

  <!-- Upload status: one PUT per file, so no percentage, but a visible "in progress" -->
  {#if uploadingName !== null}
    <div class="fb-progress" role="status">{$t('files.uploading')} {uploadingName}</div>
  {/if}

  {#if noAccess}
    <!-- #194: guest with no Nextcloud account — calm informational state, not an
         error. Guests should not normally reach /files (it is member-gated), but
         a stale link / direct hit lands here cleanly instead of on a parse error. -->
    <div class="empty-state">
      <div class="glyph"><Icon name="folder" size={22} /></div>
      <div class="ttl">{$t('files.noAccessTitle')}</div>
      <div class="fb-muted">{$t('files.noAccessBody')}</div>
    </div>
  {:else if loadError}
    <Alert variant="destructive">
      {loadError}
      <Button variant="ghost" size="sm" onclick={loadEntries}>{$t('files.retry')}</Button>
    </Alert>
  {:else if loading}
    <div class="fb-muted">{$t('files.loading')}</div>
  {:else if entries.length === 0}
    <div class="empty-state">
      <div class="glyph"><Icon name="folder" size={22} /></div>
      <div class="ttl">{$t('files.empty')}</div>
    </div>
  {:else}
    <div class="card fb-table">
      <div class="fb-head">
        <div></div>
        <div>{$t('files.col.name')}</div>
        <div>{$t('files.col.modified')}</div>
        <div>{$t('files.col.size')}</div>
        <div class="fb-col-action"></div>
      </div>
      {#each entries as entry (entry.href)}
        <div class="fb-row">
          {#if entry.isCollection}
            <Icon name="folder" size={18} class="fb-ext-icon" />
          {:else}
            <span class="fb-ext">{(entry.displayName.split('.').pop() ?? '').slice(0, 4).toUpperCase()}</span>
          {/if}
          <div class="fb-name-cell" lang="">
            {#if renamingHref === entry.href}
              <Input
                value={renameValue}
                onchange={(e) => (renameValue = (e.target as HTMLInputElement).value)}
                onblur={() => handleRename(entry)}
                onkeydown={(e) => { e.stopPropagation(); if (e.key === 'Enter') handleRename(entry); if (e.key === 'Escape') renamingHref = null }}
                class="fb-rename"
              />
            {:else if entry.isCollection}
              <button
                class="fb-name fb-name-folder"
                ondblclick={() => { if (!isUnitFolder(entry)) { renamingHref = entry.href; renameValue = entry.displayName } }}
                onclick={() => navigate(entry.href)}
              >
                {entry.displayName}
              </button>
            {:else}
              <a
                href={'/api/files/' + entry.href.replace(/^\/+/, '')}
                class="fb-name"
                ondblclick={() => { if (!readonly) { renamingHref = entry.href; renameValue = entry.displayName } }}
              >
                {entry.displayName}
              </a>
            {/if}
          </div>
          <div class="fb-meta">
            <div class="fb-mod">{formatDate(entry.lastModified)}</div>
            <div class="fb-size">{formatSize(entry.contentLength)}</div>
          </div>
          <div class="fb-actions">
            {#if !entry.isCollection && isEditableFile(entry.displayName) && !readonly}
              <!-- A new tab on every device: the editor takes the whole screen there, and the calendar and the
                   chat stay open here. noopener empties window.opener, so the tab is marked in the URL. -->
              <a
                href={editorTabHref(entry.href)}
                target="_blank"
                rel="noopener"
                class="btn btn-ghost btn-sm"
                aria-label={$t('files.open')}
              >
                <Icon name="edit" size={13} /> <span class="fb-open-label">{$t('files.open')}</span>
              </a>
            {:else if !entry.isCollection && isViewableFile(entry.displayName)}
              <a
                href={'/api/files/' + entry.href.replace(/^\/+/, '') + '?inline=1'}
                target="_blank"
                rel="noopener noreferrer"
                class="btn btn-ghost btn-sm"
                aria-label={$t('files.open')}
              >
                <Icon name="external" size={13} /> <span class="fb-open-label">{$t('files.open')}</span>
              </a>
            {/if}
            {#if !readonly && !isUnitFolder(entry)}
              <button
                class="btn btn-ghost btn-sm fb-delete"
                onclick={() => { deleteTarget = entry; showDeleteDialog = true }}
                aria-label={$t('files.delete')}
              >
                ✕
              </button>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  /* File browser rethemed against shared tokens. All file operations (upload,
     rename, delete, navigate, open-in-Collabora) and the data fetch are
     unchanged; only the table/toolbar chrome was restyled. Dialogs keep the
     shadcn primitives. Values resolve to tokens so .dark auto-switches. */
  .fb-wrap {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .fb-breadcrumb {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    color: var(--ink-muted);
    flex-wrap: wrap;
  }
  .fb-crumb {
    background: none;
    border: none;
    color: var(--ink-muted);
    cursor: pointer;
    padding: 0;
    font-size: 13px;
  }
  .fb-crumb:hover {
    color: var(--ink);
    text-decoration: underline;
  }
  .fb-crumb-sep {
    color: var(--ink-faint);
  }
  .fb-toolbar {
    display: flex;
    gap: 8px;
  }
  .fb-upload-label {
    cursor: pointer;
  }
  .fb-file-input {
    display: none;
  }
  .fb-progress,
  .fb-muted {
    font-size: 13px;
    color: var(--ink-muted);
  }

  .fb-table {
    padding: 0;
    overflow: hidden;
  }
  .fb-head,
  .fb-row {
    display: grid;
    grid-template-columns: 22px 1fr 130px 100px 160px;
    gap: 14px;
    align-items: center;
    padding: 10px 14px;
  }
  .fb-head {
    background: var(--surface-2);
    border-bottom: 1px solid var(--border);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    color: var(--ink-muted);
  }
  .fb-col-action {
    text-align: right;
  }
  .fb-row {
    border-bottom: 1px solid var(--border);
    transition: background var(--d-fast);
  }
  .fb-row:last-child {
    border-bottom: none;
  }
  .fb-row:hover {
    background: var(--surface-2);
  }
  :global(.fb-ext-icon) {
    color: var(--ink-muted);
  }
  .fb-ext {
    display: inline-grid;
    place-items: center;
    font-family: var(--font-mono);
    font-size: 8.5px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--ink-muted);
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-xs);
    width: 22px;
    height: 22px;
  }
  .fb-name-cell {
    min-width: 0;
  }
  .fb-name {
    font-size: 13.5px;
    color: var(--ink);
    text-decoration: none;
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    display: block;
    width: 100%;
  }
  .fb-name:hover {
    text-decoration: underline;
  }
  .fb-name-folder {
    font-weight: 500;
  }
  .fb-mod,
  .fb-size {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--ink-muted);
  }
  .fb-actions {
    display: flex;
    gap: 4px;
    justify-content: flex-end;
  }
  .fb-delete:hover {
    color: var(--rust);
  }
  /* Date and size are two grid cells on a desktop (the wrapper adds no box there). */
  .fb-meta {
    display: contents;
  }

  /* The inline rename field. Its size follows the component's own phone breakpoint below, not a Tailwind
     sm: variant: sm: is inclusive at 640 px, exactly where this phone block is also still active, so at 640 px
     the two disagreed and the field dropped to 28 px inside the phone layout. */
  :global(.fb-rename) {
    height: 28px;
    width: 12rem;
  }

  /* A phone. The five fixed columns (22 + 130 + 100 + 160 px) are wider than the screen, so the row actions sat
     outside the card, cut off by its overflow. Below 640 px a row is three columns, the type badge, the name
     with date and size under it, and the actions; text is 16 / 13 px and every target at least 44 px. */
  @media (max-width: 640px) {
    .fb-head {
      display: none;
    }
    .fb-row {
      grid-template-columns: 28px minmax(0, 1fr) auto;
      column-gap: 10px;
      row-gap: 0;
      padding: 6px 12px;
    }
    :global(.fb-ext-icon),
    .fb-ext {
      grid-column: 1;
      grid-row: 1 / span 2;
      align-self: center;
    }
    .fb-name-cell {
      grid-column: 2;
      grid-row: 1;
    }
    .fb-meta {
      display: flex;
      flex-wrap: wrap;
      column-gap: 12px;
      grid-column: 2;
      grid-row: 2;
      padding-bottom: 4px;
    }
    .fb-actions {
      grid-column: 3;
      grid-row: 1 / span 2;
      align-self: center;
    }
    .fb-name {
      font-size: 16px;
      min-height: 44px;
      line-height: 44px;
    }
    .fb-mod,
    .fb-size {
      font-size: 13px;
    }
    .fb-actions .btn {
      min-width: 44px;
      min-height: 44px;
      justify-content: center;
      font-size: 14px;
    }
    .fb-toolbar .btn {
      min-height: 44px;
      font-size: 14px;
    }
    .fb-crumb {
      min-height: 44px;
      padding: 0 4px;
      font-size: 14px;
    }
    .fb-breadcrumb {
      gap: 2px;
    }
    :global(.fb-rename) {
      height: 44px;
      width: 100%;
    }
  }
  /* Narrow phones: the label gives way to the icon (the accessible name stays), so the name keeps its width. */
  @media (max-width: 420px) {
    .fb-open-label {
      display: none;
    }
  }
</style>

<!-- New folder dialog -->
<Dialog open={showNewFolderDialog} onClose={closeNewFolderDialog} lang={$lang}>
  <DialogHeader>
    <DialogTitle>{$t('files.newFolder')}</DialogTitle>
  </DialogHeader>
  <div class="py-4">
    <Input
      bind:value={newFolderName}
      placeholder={$t('files.folderName')}
      aria-invalid={folderError ? 'true' : undefined}
      oninput={() => (folderError = null)}
      onkeydown={(e) => { e.stopPropagation(); if (e.key === 'Enter') createFolder() }}
    />
    {#if folderError}
      <Alert variant="destructive" class="mt-3 py-2 text-sm">{folderError}</Alert>
    {/if}
  </div>
  <DialogFooter>
    <Button variant="outline" onclick={closeNewFolderDialog}>{$t('files.cancel')}</Button>
    <Button onclick={createFolder} disabled={!newFolderName}>{$t('files.create')}</Button>
  </DialogFooter>
</Dialog>

<!-- Delete confirmation dialog -->
<Dialog open={showDeleteDialog} onClose={() => (showDeleteDialog = false)} lang={$lang}>
  <DialogHeader>
    <DialogTitle>{$t('files.deleteConfirm')}</DialogTitle>
  </DialogHeader>
  <p class="py-4 text-sm">
    {$t('files.deleteBody')} <strong lang="">{deleteTarget?.displayName}</strong>?
  </p>
  <DialogFooter>
    <Button variant="outline" onclick={() => (showDeleteDialog = false)}>{$t('files.cancel')}</Button>
    <Button variant="destructive" onclick={handleDelete}>{$t('files.delete')}</Button>
  </DialogFooter>
</Dialog>
