<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import SnapshotView from '$lib/components/handover/SnapshotView.svelte'
  import { parseSnapshotDocument } from '$lib/handover/snapshot-document'
  import type { PageData } from './$types'

  // A sealed handover, read-only. The document is the leaf's frozen one; the erased texts are marked by their paths.
  let { data }: { data: PageData } = $props()

  const snapshot = $derived(data.snapshot)
  const doc = $derived(parseSnapshotDocument(snapshot.document, snapshot.redactedPaths))
  const heading = $derived(doc?.track.name ? `${$t('handover.snapshot.title')}: ${doc.track.name}` : $t('handover.snapshot.title'))
</script>

<PageTitle title={heading} />

<div class="page-head">
  <div>
    <p class="snap-back"><a class="btn btn-sm snap-link" href="/handover/events/{snapshot.eventId}">{$t('handover.snapshot.back')}</a></p>
    <h1 class="page-title snap-title">{heading}</h1>
  </div>
</div>

{#if doc}
  <SnapshotView snapshotId={snapshot.id} document={doc} verified={data.verified} contentHash={snapshot.contentHash} auditLogId={snapshot.auditLogId} redactedCount={snapshot.redactedPaths.length} />
{:else}
  <p class="snap-note" role="alert">{$t('handover.snapshot.unreadable')}</p>
{/if}

<style>
  .snap-back {
    margin: 0 0 8px;
  }
  .snap-link {
    min-height: var(--touch-target-min);
  }
  .snap-title {
    overflow-wrap: anywhere;
  }
  .snap-note {
    font-size: 14px;
    color: var(--ink-muted);
  }
</style>
