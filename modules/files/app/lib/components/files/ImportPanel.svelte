<!-- The running or finished import: one line for the whole, one per file that is going, what failed and why.
     Mounted only while there is an import, so the leaving question exists only then. -->
<script lang="ts">
  import { beforeNavigate } from '$app/navigation'
  import { Button } from '$lib/components/ui/button'
  import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '$lib/components/ui/dialog'
  import { formatSize } from '$lib/files/format-size'
  import {
    answerConflict, cancelImport, closeImport, importRunning, importState, retryImport, type FailureReason,
  } from '$lib/files/import-run'
  import { lang, t } from '$lib/i18n'

  /** More failures than this are counted, not listed; "try again" takes them all. */
  const SHOWN = 200

  const WHY: Record<FailureReason, string> = {
    name: 'files.importWhyName',
    unreadable: 'files.importWhyUnreadable',
    folder: 'files.importWhyFolder',
    blocked: 'files.importWhyBlocked',
    taken: 'files.importWhyTaken',
    partial: 'files.importWhyPartial',
    denied: 'files.importWhyDenied',
    full: 'files.storageFull',
    unchecked: 'files.storageUnchecked',
    session: 'files.importWhySession',
    unreachable: 'files.importWhyUnreachable',
    server: 'files.importWhyServer',
  }

  const running = $derived(
    $importState !== null && ($importState.phase === 'checking' || $importState.phase === 'asking' || $importState.phase === 'uploading'),
  )

  /** The sentence of the live region: it changes with the phase, not with every file. */
  const summary = $derived.by(() => {
    const s = $importState
    if (!s) return ''
    const counts = { uploaded: s.uploaded, skipped: s.skipped, failed: s.failed.length }
    if (s.phase === 'checking') return $t('files.importChecking')
    if (s.phase === 'asking') return $t('files.importAsking')
    if (s.phase === 'uploading') return $t('files.importRunning')
    if (s.phase === 'cancelled') return $t('files.importCancelled', counts)
    return $t('files.importDone', counts)
  })

  // Opening another folder keeps the import going. Leaving the files area, or closing the tab, would end it.
  beforeNavigate((navigation) => {
    if (!importRunning()) return
    // closing or reloading the tab: the browser asks itself once the navigation is cancelled
    if (navigation.type === 'leave') return navigation.cancel()
    const path = navigation.to?.url.pathname ?? ''
    if (path === '/files' || path.startsWith('/files/')) return
    if (confirm($t('files.importLeave'))) cancelImport()
    else navigation.cancel()
  })
</script>

{#if $importState}
  {@const s = $importState}
  <section class="card imp" aria-labelledby="imp-title">
    <h2 id="imp-title" class="imp-title">{$t('files.importTitle')} <span lang="">{s.into}</span></h2>
    <p role="status">{summary}</p>
    {#if s.stopped}<p class="imp-stopped">{$t(WHY[s.stopped])}</p>{/if}

    {#if running && s.phase !== 'checking'}
      <p class="imp-count">
        {$t('files.importCount', {
          done: Math.min(s.total, s.uploaded + s.skipped + s.failed.length),
          total: s.total,
          sent: formatSize(s.bytesSent),
          size: formatSize(s.bytesTotal),
        })}
      </p>
      <progress max={s.bytesTotal || 1} value={s.bytesSent} aria-label={$t('files.importProgressLabel')}></progress>
    {/if}
    {#if s.running.length > 0}
      <ul class="imp-list" aria-label={$t('files.importRunningList')}>
        {#each s.running as file (file.id)}
          <li>
            <span lang="">{file.name}</span>
            <!-- a file that goes as one request has no steps in between: the bar says "busy" -->
            <progress max={file.size || 1} value={file.sent > 0 ? file.sent : undefined} aria-label={file.name}></progress>
          </li>
        {/each}
      </ul>
    {/if}

    {#if s.failed.length > 0}
      <h3 id="imp-failed" class="imp-title">{$t('files.importFailedTitle', { count: s.failed.length })}</h3>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -- a long list scrolls, so a keyboard has to reach it -->
      <ul class="imp-list imp-failed" aria-labelledby="imp-failed" tabindex="0">
        {#each s.failed.slice(0, SHOWN) as failure, i (i)}
          <li><span lang="">{failure.name}</span>: {$t(WHY[failure.reason])}</li>
        {/each}
      </ul>
      {#if s.failed.length > SHOWN}<p>{$t('files.importMore', { count: s.failed.length - SHOWN })}</p>{/if}
    {/if}

    <div class="imp-actions">
      {#if running}
        <button type="button" class="btn btn-sm" onclick={cancelImport}>{$t('files.importCancel')}</button>
      {:else}
        <!-- a new tab: this one keeps the chosen files, so that "try again" still has them -->
        {#if s.stopped === 'session'}
          <a class="btn btn-sm" href="/auth/login?callbackUrl=%2Ffiles" target="_blank" rel="noopener">{$t('files.importSignIn')}</a>
        {/if}
        {#if s.failed.length > 0}
          <button type="button" class="btn btn-primary btn-sm" onclick={retryImport}>{$t('files.importRetry')}</button>
        {/if}
        <button type="button" class="btn btn-sm" onclick={closeImport}>{$t('files.importClose')}</button>
      {/if}
    </div>
  </section>

  <Dialog open={s.phase === 'asking'} onClose={cancelImport} lang={$lang}>
    <DialogHeader>
      <DialogTitle>{$t('files.importConflictTitle')}</DialogTitle>
    </DialogHeader>
    <div class="py-4 text-sm space-y-2">
      <p>{$t('files.importConflictBody', { count: s.conflicts?.count ?? 0 })}</p>
      <ul class="imp-names">
        {#each s.conflicts?.names ?? [] as name, i (i)}<li lang="">{name}</li>{/each}
      </ul>
      <p>{$t('files.importConflictNote')}</p>
    </div>
    <DialogFooter>
      <Button variant="outline" onclick={cancelImport}>{$t('files.importCancel')}</Button>
      <Button variant="destructive" onclick={() => answerConflict('replace')}>{$t('files.importReplace')}</Button>
      <Button variant="outline" onclick={() => answerConflict('keep')}>{$t('files.importKeep')}</Button>
      <Button onclick={() => answerConflict('skip')}>{$t('files.importSkip')}</Button>
    </DialogFooter>
  </Dialog>
{/if}

<style>
  .imp {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px;
    font-size: 13px;
  }
  .imp p {
    margin: 0;
  }
  .imp-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .imp-stopped {
    color: var(--rust);
  }
  .imp progress {
    width: 100%;
  }
  .imp-list,
  .imp-names {
    margin: 0;
    padding: 0;
    list-style: none;
    overflow-wrap: anywhere;
  }
  .imp-failed {
    max-height: 16em;
    overflow-y: auto;
  }
  .imp-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  @media (max-width: 640px) {
    .imp {
      font-size: 14px;
    }
    .imp-actions .btn {
      min-height: 44px;
      font-size: 14px;
    }
  }
</style>
