<script lang="ts">
  import { currentIntlTag } from '$lib/i18n/format'
  import { Alert } from '$lib/components/ui/alert'
  import { Button } from '$lib/components/ui/button'
  import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '$lib/components/ui/dialog'
  import { Input } from '$lib/components/ui/input'
  import Icon from '$lib/components/ui/Icon.svelte'
  import type { DavEntry } from '$lib/server/files/nextcloud-client'
  import { goto } from '$app/navigation'
  import { isEditableFile, isViewableFile } from '$lib/files/editable-types'
  import { editorTabHref } from '$lib/files/editor-close'
  import { formatSize } from '$lib/files/format-size'
  import { importState, startImport } from '$lib/files/import-run'
  import { selectionFromDrop, selectionFromFiles, type Selection } from '$lib/files/import-selection'
  import ImportPanel from './ImportPanel.svelte'
  import { untrack } from 'svelte'
  import { get } from 'svelte/store'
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
  let fileInput = $state<HTMLInputElement | null>(null)
  let folderInput = $state<HTMLInputElement | null>(null)
  // files are held over the list
  let dragging = $state(false)

  let showNewFolderDialog = $state(false)
  let newFolderName = $state('')
  // Why the dialog did not create the folder (a refused name, or the server's refusal); shown inside the dialog.
  let folderError = $state<string | null>(null)
  let showDeleteDialog = $state(false)
  let deleteTarget = $state<DavEntry | null>(null)
  // The rename dialog: the entry being renamed, the name typed, and why the dialog did not rename (a refused name,
  // a name that is taken, the server's refusal), shown inside the dialog.
  let renameTarget = $state<DavEntry | null>(null)
  let renameName = $state('')
  let renameError = $state<string | null>(null)
  let renameBusy = $state(false)
  // Why a delete did not happen; shown above the list.
  let actionError = $state<string | null>(null)
  // The unit's folder the server does not show this member: a plain state, no actions (not a failure to retry).
  let folderDenied = $state(false)
  // The folder is not there (a path typed by hand, a folder deleted meanwhile): a plain state with the way back.
  let notFound = $state(false)
  // The listing says nothing can be created here (an archived or read-only folder).
  let noCreate = $state(false)

  async function loadEntries() {
    loading = true
    loadError = null
    actionError = null
    noAccess = false
    folderDenied = false
    notFound = false
    noCreate = false
    try {
      // rootPath is decoded: encoded here, or a # or ? in a folder name would cut the URL off.
      // ?list=1: a folder's name may end like a file name, which the API otherwise takes for a download
      const url = '/api/files/' + encodedPath(rootPath.replace(/^\/+/, '')) + '?list=1'
      const res = await fetch(url)
      if (res.status === 401) {
        // Session expired or Keycloak token refresh failed. The API now
        // returns 401 JSON (not an HTML login redirect), so bounce the user
        // through login and back rather than showing a dead error.
        goto('/auth/login?callbackUrl=' + encodeURIComponent('/files' + (rootPath ? '/' + encodedPath(rootPath.replace(/^\/+/, '')) : '')))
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
      // A unit's folder this member does not see (the server read it off Nextcloud's own answer), or a folder
      // Nextcloud refuses: said plainly, with no raw status and no retry. A folder that is not there likewise.
      if (json.reason === 'no_folder_access' || res.status === 403) {
        folderDenied = true
        return
      }
      if (res.status === 404) {
        // at the top level there is no folder to be gone: a retry, not a button back to this very page
        if (rootPath.replace(/^\/+/, '') === '') loadError = $t('files.loadFailed')
        else notFound = true
        return
      }
      if (!json.success) {
        // Typed server failure (e.g. nextcloud_unavailable, #161) → retry state.
        loadError = json.reason === 'nextcloud_unavailable'
          ? $t('files.loadFailed')
          : (json.error ?? `HTTP ${res.status}`)
        return
      }
      noCreate = json.can_create === false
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
    const crumbs: { label: string; path: string }[] = [{ label: $t('nav.item.documents'), path: '' }]
    let accumulated = ''
    for (const p of parts) {
      // the first segment can be a unit's id: shown by the unit's name, navigated by its address
      const label = accumulated === '' ? (rootLabels[p] ?? p) : p
      accumulated = accumulated ? accumulated + '/' + p : p
      // navigate() takes the address as it goes into the URL, like a listing entry's href
      crumbs.push({ label, path: encodedPath(accumulated) })
    }
    return crumbs
  }

  /** The top level of a unit's folder follows the unit's name: it is renamed and removed with the unit, not here. */
  function isUnitFolder(entry: DavEntry): boolean {
    return entry.isCollection && isUnitSegment(entry.href)
  }

  function formatDate(raw: string): string {
    if (!raw) return '—'
    try {
      return new Intl.DateTimeFormat(currentIntlTag(), {
        dateStyle: 'short',
        timeStyle: 'short'
      }).format(new Date(raw))
    } catch {
      return raw
    }
  }

  const importing = $derived(
    $importState !== null && $importState.phase !== 'done' && $importState.phase !== 'cancelled',
  )
  // an archived or read-only folder, and one that is not shown, takes nothing
  const takesFiles = $derived(!readonly && !noCreate && !folderDenied && !notFound && !noAccess)

  // the list is read again once when an import ends, not after each file. Not after an import the end of the sign-in
  // stopped: that read would go to the sign-in page and take the list of what is missing with it
  const endedRun = (s = $importState) =>
    s && s.stopped !== 'session' && (s.phase === 'done' || s.phase === 'cancelled') ? s.run : null
  let seenRun = endedRun(get(importState))
  $effect(() => {
    const run = endedRun()
    if (run === null || run === seenRun) return
    seenRun = run
    untrack(() => void loadEntries())
  })

  /** The target is the folder shown now, also when the selection is still being read and another folder is opened. */
  function upload(selection: Selection | Promise<Selection>) {
    const into = breadcrumbs().map((crumb) => crumb.label).join(' / ')
    startImport(rootPath, into, selection)
  }

  function handlePicked(event: Event) {
    const input = event.target as HTMLInputElement
    // copied out before the input is emptied, so that the same selection can be chosen again
    const selection = selectionFromFiles(input.files ?? [])
    input.value = ''
    if (selection.files.length > 0) upload(selection)
  }

  const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false

  function handleDragOver(event: DragEvent) {
    if (!takesFiles || !carriesFiles(event)) return
    // cancelled while an import runs too: otherwise the browser opens a dropped file and leaves the page
    event.preventDefault()
    dragging = !importing
  }

  function handleDragLeave(event: DragEvent) {
    const area = event.currentTarget as HTMLElement
    if (!area.contains(event.relatedTarget as Node | null)) dragging = false
  }

  function handleDrop(event: DragEvent) {
    if (!takesFiles || !carriesFiles(event)) return
    event.preventDefault()
    dragging = false
    if (importing) return
    upload(selectionFromDrop(event.dataTransfer!))
  }

  async function handleDelete() {
    const target = deleteTarget
    if (!target) return
    actionError = null
    try {
      const res = await fetch('/api/files/' + target.href.replace(/^\/+/, ''), { method: 'DELETE' })
      if (res.ok) {
        entries = entries.filter((e) => e.href !== target.href)
      } else {
        actionError = $t('files.deleteFailed')
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[FileBrowser] delete failed', e)
      actionError = $t('files.deleteFailed')
    }
    showDeleteDialog = false
    deleteTarget = null
  }

  const NAME_PROBLEM_KEY: Record<FolderNameProblem, string> = {
    empty: 'files.nameEmpty',
    separator: 'files.nameSeparator',
    dots: 'files.nameDots',
    characters: 'files.nameCharacters'
  }

  function openRenameDialog(entry: DavEntry) {
    renameTarget = entry
    renameName = entry.displayName
    renameError = null
  }

  function closeRenameDialog() {
    renameTarget = null
    renameError = null
  }

  /** A decoded path as it goes into a URL or the JSON body of a rename: each segment percent-encoded once. */
  function encodedPath(path: string): string {
    return path.split('/').map(encodeURIComponent).join('/')
  }

  async function submitRename() {
    const entry = renameTarget
    if (!entry || renameBusy) return
    // The same rule as a new folder: a separator or a dot name would leave this folder; refused here with the
    // reason before anything is sent (the API refuses it too).
    const problem = folderNameProblem(renameName)
    if (problem) {
      renameError = $t(NAME_PROBLEM_KEY[problem])
      return
    }
    if (renameName === entry.displayName) {
      closeRenameDialog()
      return
    }
    // A name that is already in this folder: the server would refuse it too (nothing is overwritten); said before the round trip.
    if (entries.some((e) => e.href !== entry.href && e.displayName === renameName)) {
      renameError = $t('files.nameTaken')
      return
    }
    // The destination is the full path (this folder + the new name): the server reads it relative to the member's
    // root and checks it like every other path, so each segment is sent encoded once.
    const destination = encodedPath((rootPath ? rootPath + '/' : '') + renameName)
    renameBusy = true
    try {
      const res = await fetch('/api/files/' + entry.href.replace(/^\/+/, ''), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rename', destination })
      })
      if (!res.ok) {
        renameError = res.status === 409 ? $t('files.nameTaken') : $t('files.renameFailed')
        return
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[FileBrowser] rename failed', e)
      renameError = $t('files.renameFailed')
      return
    } finally {
      renameBusy = false
    }
    closeRenameDialog()
    await loadEntries()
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
<div
  class="fb-wrap"
  class:fb-dragging={dragging}
  lang={$lang}
  role="presentation"
  ondragover={handleDragOver}
  ondragleave={handleDragLeave}
  ondrop={handleDrop}
>
  <!-- Breadcrumb -->
  <nav class="fb-breadcrumb">
    {#each breadcrumbs() as crumb, i (crumb.path)}
      {#if i > 0}<span class="fb-crumb-sep">/</span>{/if}
      <button class="fb-crumb" lang={i === 0 ? undefined : ''} onclick={() => navigate(crumb.path)}>{crumb.label}</button>
    {/each}
  </nav>

  <!-- Toolbar: not offered where there is nothing to act on (a folder that is not shown to this member, or not there) -->
  {#if !readonly && !noCreate && !folderDenied && !notFound}
    <div class="fb-toolbar">
      <!-- Buttons, not labels around hidden inputs: a keyboard reaches them, and a screen reader names them. A
           native input is only the picker a button opens, out of the tab order and the accessibility tree. -->
      <button
        type="button"
        class="btn btn-sm"
        aria-describedby="fb-upload-hint"
        disabled={importing}
        onclick={() => fileInput?.click()}
      >
        <Icon name="upload" size={14} />
        {$t('files.upload')}
      </button>
      <input
        bind:this={fileInput}
        type="file"
        multiple
        class="fb-file-input"
        tabindex="-1"
        aria-hidden="true"
        disabled={importing}
        onchange={handlePicked}
      />
      <button
        type="button"
        class="btn btn-sm"
        aria-describedby="fb-upload-hint"
        disabled={importing}
        onclick={() => folderInput?.click()}
      >
        <Icon name="folder" size={14} />
        {$t('files.uploadFolder')}
      </button>
      <input
        bind:this={folderInput}
        type="file"
        multiple
        webkitdirectory
        class="fb-file-input"
        tabindex="-1"
        aria-hidden="true"
        disabled={importing}
        onchange={handlePicked}
      />
      <button class="btn btn-primary btn-sm" onclick={openNewFolderDialog}>
        <Icon name="plus" size={14} />
        {$t('files.newFolder')}
      </button>
    </div>
  {/if}

  {#if takesFiles}
    <p id="fb-upload-hint" class="fb-muted fb-hint">{$t('files.existingHint')}</p>
  {/if}
  {#if dragging}<div class="fb-drop">{$t('files.dropHere')}</div>{/if}

  <!-- the import goes on while another folder is opened -->
  {#if $importState}<ImportPanel />{/if}

  {#if noAccess}
    <!-- #194: guest with no Nextcloud account — calm informational state, not an
         error. Guests should not normally reach /files (it is member-gated), but
         a stale link / direct hit lands here cleanly instead of on a parse error. -->
    <div class="empty-state">
      <div class="glyph"><Icon name="folder" size={22} /></div>
      <div class="ttl">{$t('files.noAccessTitle')}</div>
      <div class="fb-muted">{$t('files.noAccessBody')}</div>
    </div>
  {:else if folderDenied}
    <!-- The folder of a unit the member is not shown: Nextcloud's own answer, read by the server. A plain
         state, not an error to retry, and nothing to upload into. -->
    <div class="empty-state">
      <div class="glyph"><Icon name="folder" size={22} /></div>
      <div class="ttl">{$t('files.noFolderAccessTitle')}</div>
      <div class="fb-muted">{$t('files.noFolderAccessBody')}</div>
    </div>
  {:else if notFound}
    <div class="empty-state">
      <div class="glyph"><Icon name="folder" size={22} /></div>
      <div class="ttl">{$t('files.notFoundTitle')}</div>
      <button class="btn btn-sm" onclick={() => navigate('')}>{$t('files.backToFiles')}</button>
    </div>
  {:else if loadError}
    <Alert variant="destructive">
      {loadError}
      <Button variant="ghost" size="sm" onclick={loadEntries}>{$t('files.retry')}</Button>
    </Alert>
  {:else if loading}
    <div class="fb-muted">{$t('files.loading')}</div>
  {:else if entries.length === 0}
    {#if actionError}<Alert variant="destructive">{actionError}</Alert>{/if}
    <div class="empty-state">
      <div class="glyph"><Icon name="folder" size={22} /></div>
      <div class="ttl">{$t('files.empty')}</div>
    </div>
  {:else}
    {#if actionError}<Alert variant="destructive">{actionError}</Alert>{/if}
    <div class="card fb-table" role="table" aria-label={$t('files.listLabel')}>
      <div class="fb-head" role="row">
        <div aria-hidden="true"></div>
        <div role="columnheader">{$t('files.col.name')}</div>
        <div role="columnheader">{$t('files.col.modified')}</div>
        <div role="columnheader">{$t('files.col.size')}</div>
        <div class="fb-col-action" role="columnheader"><span class="sr-only">{$t('files.col.actions')}</span></div>
      </div>
      {#each entries as entry (entry.href)}
        <div class="fb-row" role="row">
          {#if entry.isCollection}
            <Icon name="folder" size={18} class="fb-ext-icon" />
          {:else}
            <span class="fb-ext" aria-hidden="true">{(entry.displayName.split('.').pop() ?? '').slice(0, 4).toUpperCase()}</span>
          {/if}
          <div class="fb-name-cell" lang="" role="cell">
            {#if entry.isCollection}
              <button class="fb-name fb-name-folder" onclick={() => navigate(entry.href)}>
                {entry.displayName}
              </button>
            {:else}
              <!-- download: the server sends it as an attachment anyway, and the router leaves the click alone, so it
                   never counts as leaving the page while files are going up -->
              <a href={'/api/files/' + entry.href.replace(/^\/+/, '')} class="fb-name" download>
                {entry.displayName}
              </a>
            {/if}
          </div>
          <div class="fb-meta">
            <div class="fb-mod" role="cell">{formatDate(entry.lastModified)}</div>
            <div class="fb-size" role="cell">{formatSize(entry.contentLength)}</div>
          </div>
          <div class="fb-actions" role="cell">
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
              <!-- The accessible names carry the item: a screen reader lists many identical buttons otherwise.
                   lang="": the item's name is the person's own text, whatever its language. -->
              <button
                class="btn btn-ghost btn-sm fb-rename-btn"
                onclick={() => openRenameDialog(entry)}
                aria-label={`${$t('files.rename')}: ${entry.displayName}`}
              >
                ✎
              </button>
              <button
                class="btn btn-ghost btn-sm fb-delete"
                onclick={() => { deleteTarget = entry; showDeleteDialog = true }}
                aria-label={`${$t('files.delete')}: ${entry.displayName}`}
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
  /* File browser rethemed against shared tokens. Dialogs keep the shadcn
     primitives. Values resolve to tokens so .dark auto-switches. */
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
    flex-wrap: wrap;
    gap: 8px;
  }
  .fb-hint {
    margin: 0;
  }
  .fb-dragging {
    outline: 2px dashed var(--ink-muted);
    outline-offset: 6px;
  }
  .fb-drop {
    border: 2px dashed var(--border);
    border-radius: var(--r-xs);
    padding: 16px;
    text-align: center;
    color: var(--ink);
  }
  .fb-file-input {
    display: none;
  }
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
    /* The fields of the new-folder and rename dialogs (the Input component's own element, so :global): a touch
       target, and 16 px text, below which a phone browser zooms the page in when the field takes focus. */
    :global(.fb-dialog-input) {
      min-height: 44px;
      font-size: 16px;
    }
  }
  /* Narrow phones: the label gives way to the icon (the accessible name stays), so the name keeps its width. The
     three row actions (open, rename, delete) are 44 px targets each: three in a line would take the name's width,
     so the third wraps under the first two. */
  @media (max-width: 420px) {
    .fb-open-label {
      display: none;
    }
    .fb-actions {
      flex-wrap: wrap;
      max-width: calc(44px * 2 + 4px);
    }
  }
</style>

<!-- New folder dialog -->
<Dialog open={showNewFolderDialog} onClose={closeNewFolderDialog} lang={$lang}>
  <DialogHeader>
    <DialogTitle>{$t('files.newFolder')}</DialogTitle>
  </DialogHeader>
  <div class="py-4">
    <!-- a real label, not only the placeholder (which is gone as soon as something is typed) -->
    <label for="fb-new-folder-name" class="sr-only">{$t('files.newFolderLabel')}</label>
    <Input
      id="fb-new-folder-name"
      class="fb-dialog-input"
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

<!-- Rename dialog: the same shape as the new-folder dialog, the same rule for the name -->
<Dialog open={renameTarget !== null} onClose={closeRenameDialog} lang={$lang}>
  <DialogHeader>
    <DialogTitle>{$t('files.rename')}</DialogTitle>
  </DialogHeader>
  <div class="py-4">
    <label for="fb-rename-name" class="mb-1 block text-sm">{$t('files.newName')}</label>
    <Input
      id="fb-rename-name"
      class="fb-dialog-input"
      bind:value={renameName}
      lang=""
      aria-invalid={renameError ? 'true' : undefined}
      oninput={() => (renameError = null)}
      onkeydown={(e) => { e.stopPropagation(); if (e.key === 'Enter') submitRename() }}
    />
    {#if renameError}
      <Alert variant="destructive" class="mt-3 py-2 text-sm">{renameError}</Alert>
    {/if}
  </div>
  <DialogFooter>
    <Button variant="outline" onclick={closeRenameDialog}>{$t('files.cancel')}</Button>
    <Button onclick={submitRename} disabled={renameBusy}>{$t('files.rename')}</Button>
  </DialogFooter>
</Dialog>

<!-- Delete confirmation dialog -->
<Dialog open={showDeleteDialog} onClose={() => (showDeleteDialog = false)} lang={$lang}>
  <DialogHeader>
    <DialogTitle>{$t('files.deleteConfirm')}</DialogTitle>
  </DialogHeader>
  <div class="py-4 text-sm space-y-2">
    <p>{deleteTarget?.isCollection ? $t('files.deleteBodyFolder') : $t('files.deleteBodyFile')}</p>
    <p><strong lang="">{deleteTarget?.displayName}</strong></p>
    {#if deleteTarget?.isCollection}<p>{$t('files.deleteFolderContents')}</p>{/if}
  </div>
  <DialogFooter>
    <Button variant="outline" onclick={() => (showDeleteDialog = false)}>{$t('files.cancel')}</Button>
    <Button variant="destructive" onclick={handleDelete}>{$t('files.delete')}</Button>
  </DialogFooter>
</Dialog>
