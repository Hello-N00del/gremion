<script lang="ts">
  import { lang, t } from '$lib/i18n'
  import { formatMoment } from '$lib/handover/format'
  import { partyLabel, sectionLabel, type PartyKind, type SectionType } from '$lib/handover/meta'
  import type { SnapshotDocument } from '$lib/handover/snapshot-document'
  import ContributionSection from './ContributionSection.svelte'

  // A sealed handover, for reading: nothing here can be changed (there is no form, no field, no button), and the page
  // says so. What it shows is the frozen document: the playbook as it was, what the modules contributed, who signed in
  // which capacity and when, the gaps that were recorded, the successor's questions, and how long the record is kept.
  // A text that was erased on request is marked as erased (its path is in `document.redacted`), never shown as empty.
  // `verified` is the check of the checksum (the leaf's verdict, read by the app): a snapshot that fails it says so.
  let {
    snapshotId,
    document: doc,
    verified,
    contentHash,
    auditLogId,
    redactedCount,
  }: { snapshotId: string; document: SnapshotDocument; verified: boolean; contentHash: string; auditLogId: string | null; redactedCount: number } = $props()

  const mark = $derived($t('handover.snapshot.redacted'))
  const sectionTitle = (title: string | null, type: string | null): string => {
    if (title !== null) return title
    return mark
  }
  const typeName = (type: string | null): string | null => {
    if (type === null) return null
    try {
      return sectionLabel(type as SectionType)
    } catch {
      return null
    }
  }
  const anchorLabel = $derived(doc.retention.anchor === null ? '' : $t(`handover.pdf.anchor.${doc.retention.anchor}`))
  const gapTarget = (g: SnapshotDocument['gaps'][number]): string | null => {
    if (g.sectionId !== null) return doc.sections.find((s) => s.id === g.sectionId)?.title ?? mark
    return g.stepKey
  }
</script>

<div class="snap">
  <p class="snap-notice" role="note">{$t('handover.snapshot.readOnly')}</p>

  <div class="snap-facts">
    {#if doc.frozenAt}<p class="snap-fact">{$t('handover.snapshot.sealedAt', { when: formatMoment(doc.frozenAt, $lang) })}</p>{/if}
    <p class="snap-fact">{$t('handover.snapshot.hash')}: <code class="snap-hash">{contentHash}</code></p>
    {#if auditLogId}
      <p class="snap-fact">{$t('handover.snapshot.audit', { id: auditLogId })}</p>
    {:else}
      <p class="snap-fact">{$t('handover.snapshot.auditPending')}</p>
    {/if}
    {#if verified}
      <p class="snap-fact snap-ok">{$t('handover.snapshot.verified')}</p>
    {:else}
      <p class="snap-fact snap-bad" role="alert">{$t('handover.snapshot.notVerified')}</p>
    {/if}
    {#if redactedCount > 0}<p class="snap-fact">{$t('handover.snapshot.redactions', { count: redactedCount })}</p>{/if}
    <a class="btn btn-primary snap-pdf" href="/handover/snapshots/{snapshotId}/pdf" download>{$t('handover.snapshot.pdf')}</a>
  </div>

  <h2 class="snap-heading">{$t('handover.snapshot.sections')}</h2>
  {#each doc.sections as s, i (`${s.id}:${i}`)}
    <section class="snap-section">
      <h3 class="snap-section-title">{sectionTitle(s.title, s.sectionType)}{#if typeName(s.sectionType) && s.title !== typeName(s.sectionType)}<span class="snap-type"> ({typeName(s.sectionType)})</span>{/if}</h3>
      {#if s.body !== null && s.body.trim() !== ''}
        <p class="snap-text">{s.body}</p>
      {:else if doc.redacted.has(`/sections/${i}/body`)}
        <p class="snap-empty">{mark}</p>
      {:else}
        <p class="snap-empty">{$t('handover.snapshot.empty')}</p>
      {/if}
    </section>
  {/each}

  <ContributionSection contributions={doc.contributions} people={{}} canRefresh={false} />

  <h2 class="snap-heading">{$t('handover.snapshot.signatures')}</h2>
  <ul class="snap-list">
    {#each doc.signatories as s, i (`${s.id}:${i}`)}
      <li class="snap-item">
        <span class="snap-name">{s.displayName ?? mark}</span>
        <span class="snap-party">{s.partyKind ? partyLabel(s.partyKind as PartyKind) : ''}</span>
        <span class="snap-when">{s.signedAt ? formatMoment(s.signedAt, $lang) : $t('handover.pdf.notSigned')}</span>
        {#if s.signedAt}<span class="snap-capacity">{s.capacity ?? mark}</span>{/if}
      </li>
    {/each}
  </ul>

  {#if doc.gaps.length > 0}
    <h2 class="snap-heading">{$t('handover.snapshot.gaps')}</h2>
    <ul class="snap-list">
      {#each doc.gaps as g, i (`${g.id}:${i}`)}
        <li class="snap-item">
          {#if gapTarget(g)}<span class="snap-name">{gapTarget(g)}</span>{/if}
          <span class="snap-party">{g.code === null ? mark : $t(`handover.gap.code.${g.code}`)}</span>
          {#if g.note}<span class="snap-text">{g.note}</span>{:else if doc.redacted.has(`/gaps/${i}/note`)}<span class="snap-empty">{mark}</span>{/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if doc.questions.length > 0}
    <h2 class="snap-heading">{$t('handover.snapshot.questions')}</h2>
    <ul class="snap-list">
      {#each doc.questions as q, i (`${q.id}:${i}`)}
        <li class="snap-item snap-question">
          <p class="snap-text">{q.question ?? mark}</p>
          {#if q.answer}<p class="snap-text">{q.answer}</p>{:else if doc.redacted.has(`/questions/${i}/answer`)}<p class="snap-empty">{mark}</p>{:else}<p class="snap-empty">{$t('handover.pdf.unanswered')}</p>{/if}
        </li>
      {/each}
    </ul>
  {/if}

  <h2 class="snap-heading">{$t('handover.snapshot.retention')}</h2>
  <p class="snap-fact">
    {$t('handover.snapshot.retentionLine', {
      row: doc.retention.rowId ?? '',
      years: doc.retention.years,
      anchor: anchorLabel,
      date: doc.retention.anchorDate ?? '',
      until: doc.retention.retainUntil ?? '',
    })}
  </p>
</div>

<style>
  .snap {
    min-width: 0;
  }
  .snap-notice {
    margin: 0 0 12px;
    padding: 8px 12px;
    font-size: 13px;
    color: var(--ink-2);
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .snap-facts {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 12px;
  }
  .snap-fact {
    margin: 0;
    font-size: 13px;
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
  .snap-hash {
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .snap-bad {
    color: var(--danger, #b3261e);
    font-weight: 600;
  }
  .snap-pdf {
    min-height: var(--touch-target-min);
    align-self: flex-start;
    margin-top: 6px;
  }
  .snap-heading {
    margin: 18px 0 6px;
    font-size: 16px;
    font-weight: 600;
  }
  .snap-section {
    padding: 10px 0;
    border-top: 1px solid var(--border);
    min-width: 0;
  }
  .snap-section-title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .snap-type {
    font-weight: 400;
    color: var(--ink-muted);
  }
  .snap-text {
    margin: 6px 0 0;
    font-size: 14px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .snap-empty {
    margin: 6px 0 0;
    font-size: 13px;
    color: var(--ink-faint);
  }
  .snap-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .snap-item {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 12px;
    font-size: 14px;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .snap-question {
    flex-direction: column;
  }
  .snap-name {
    font-weight: 600;
  }
  .snap-party,
  .snap-when,
  .snap-capacity {
    color: var(--ink-2);
    font-size: 13px;
  }
</style>
