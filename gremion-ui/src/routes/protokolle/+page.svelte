<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  // Aggregate Protokolle (meeting minutes) surface. v4 nav links here from the
  // Gremien section. Aggregates every committee's protocols (0007_protocols);
  // the table renders when rows exist, otherwise the first-class empty state.
  import type { PageData } from './$types'
  import Icon from '$lib/components/ui/Icon.svelte'
  import Pill from '$lib/components/pills/Pill.svelte'
  import { deriveHue } from '$lib/governance/committee-color'
  import { protocolStatusView } from '$lib/governance/protocol-status'

  let { data }: { data: PageData } = $props()

  const protocols = $derived(data.protocols)

  function fmtDate(iso: string): string {
    const [y, m, d] = iso.split('-')
    return `${d}.${m}.${y}`
  }
</script>

<PageTitle title={$t('palette.section.minutes')} />

<div class="page">
  <header class="page-head">
    <div class="eyebrow">{$t('minutes.minutesMeetingDocumentation')}</div>
    <h1 class="display">{$t('palette.section.minutes')}</h1>
    <p class="page-sub">{$t('minutes.meetingMinutesAllCommittees')}</p>
  </header>

  {#if protocols.length === 0}
    <div class="empty-state">
      <div class="glyph"><Icon name="file-text" size={22} /></div>
      <div class="ttl">{$t('minutes.noMinutesYet')}</div>
      <div class="sub">
        {$t('minutes.asSoonAsCommittees')}
        <a href="/committees">{$t('nav.item.committees')}</a>.
      </div>
    </div>
  {:else}
    <div class="card tbl">
      <div class="tbl-row tbl-head">
        <div>{$t('members.date')}</div>
        <div>{$t('minutes.meeting')}</div>
        <div>{$t('committee.kind.generic')}</div>
        <div>{$t('minutes.resolutionsTasks')}</div>
        <div>{$t('minutes.present')}</div>
        <div>{$t('minutes.status2')}</div>
      </div>
      {#each protocols as p (p.id)}
        {@const hue = deriveHue(p.committeeId)}
        {@const view = protocolStatusView(p.status)}
        <div class="tbl-row">
          <div class="mono td-muted">{fmtDate(p.meetingDate)}</div>
          <div class="td-primary td-trunc">{p.title}</div>
          <div>
            <span class="com-mono" style="--c-hue: {hue};">
              <span class="bar"></span>{p.committeeName}
            </span>
          </div>
          <!-- tops = resolutions + action items (see listProtocols), so the cell
               names that for a screen reader instead of a bare number. -->
          <div class="mono">
            <span aria-hidden="true">{p.tops}</span>
            <span class="sr-only">{p.tops === 1 ? $t('minutes.1ResolutionTask') : $t('minutes.resolutionsTasks2', { tops: p.tops })}</span>
          </div>
          <div class="mono td-muted">{p.attended}/{p.total}</div>
          <div class="status-cell">
            <Pill tone={view.tone} icon={view.icon}>{view.compactLabel}</Pill>
            <!-- TASK-009 kernel lane (F1 drift): points at the real,
                 already-working per-committee editor. Gated on
                 data.isAdmin — the exact permission that route itself
                 enforces for writes (Role.CouncilAdmin). aria-label names
                 the protocol: "Bearbeiten"/"Öffnen" repeats verbatim across
                 every row, otherwise ambiguous for a screen-reader user
                 navigating by a links list (same class of fix as
                 OrgDetailPanel's "Verwalten" link, 008372e). -->
            {#if data.isAdmin}
              {@const label = view.linkLabel}
              <a
                class="row-link"
                href={`/members/committees/${p.committeeId}/protokolle/${p.id}`}
                aria-label={`${label} — ${p.title}`}
              >
                {label}
              </a>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .page {
    width: 100%;
    max-width: 1180px;
  }
  .page-head {
    margin-bottom: 18px;
  }
  .page-head h1 {
    font-size: 26px;
    font-weight: 600;
    letter-spacing: -0.02em;
    margin-top: 4px;
  }
  .page-sub {
    color: var(--ink-muted);
    font-size: 13.5px;
    margin-top: 6px;
  }
  .empty-state a {
    color: var(--accent-ink);
    text-decoration: none;
  }
  .empty-state a:hover {
    text-decoration: underline;
  }

  .tbl {
    overflow: hidden;
  }
  .tbl-row {
    display: grid;
    grid-template-columns: 90px 1fr 200px 150px 100px 150px;
    gap: 12px;
    align-items: center;
    padding: 11px 16px;
    border-bottom: 1px solid var(--border);
    font-size: 13px;
    color: var(--ink);
  }
  .tbl-row:last-child {
    border-bottom: none;
  }
  .tbl-head {
    background: var(--surface-2);
    font-family: var(--font-mono);
    font-size: 10px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-muted);
  }
  .td-primary {
    font-weight: 500;
  }
  .td-muted {
    color: var(--ink-muted);
    font-size: 12px;
  }
  .td-trunc {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .com-mono {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--ink-2);
  }
  .com-mono .bar {
    width: 3px;
    height: 12px;
    border-radius: 2px;
    background: oklch(55% 0.13 var(--c-hue, 252));
    flex-shrink: 0;
  }
  :global(.dark) .com-mono .bar {
    background: oklch(72% 0.14 var(--c-hue, 252));
  }

  .status-cell {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .row-link {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--accent-ink);
    text-decoration: none;
  }
  .row-link:hover {
    text-decoration: underline;
  }
  /* Phones: the row link is a 44 x 44 touch target (operator rule below 640 px). */
  @media (max-width: 639.98px) {
    .row-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: var(--touch-target-min);
      min-width: var(--touch-target-min);
    }
  }
</style>
