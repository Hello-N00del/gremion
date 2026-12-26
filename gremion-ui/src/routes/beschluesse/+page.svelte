<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  // Aggregate Beschlüsse (resolution book) surface. v4 nav links here from the
  // Gremien section. It lists the resolutions of published protocols (the
  // canonical 0007_protocols source): a passed one bold, a rejected, withdrawn
  // or never voted one in the faded colour and named in words. The search is a
  // GET form, so it can be linked and works without JavaScript.
  //
  // T6 (#320 contestability): the member role and above sees the 'Anfechten'
  // affordance on a passed resolution (the server refuses anyone else and any
  // other result: POST /api/protocols/resolutions/[resId]/challenges); everyone
  // sees the $t('minutes.objectionOpen') badge; the disposition controls (stattgeben/abweisen +
  // Anmerkung, PATCH …/challenges/[challengeId]) render ONLY for CouncilAdmin
  // (data.isAdmin, gated server-side in +page.server.ts).
  import type { PageData } from './$types'
  import Icon from '$lib/components/ui/Icon.svelte'
  import Pill from '$lib/components/pills/Pill.svelte'
  import { deriveHue } from '$lib/governance/committee-color'
  import { moduleHref } from '$lib/modules/registry'
  import {
    CHALLENGE_GROUNDS_MAX,
    validateChallengeGrounds,
    buildChallengePayload,
  } from '$lib/governance/challenge-form'
  import { invalidateAll } from '$app/navigation'

  let { data }: { data: PageData } = $props()

  type Entry = PageData['beschluesse'][number]

  // Only point at /votes when a registered module owns it — the empty state is
  // exactly what a fresh instance shows, so a dead link here is the first thing
  // a new deployment sees.
  const votesHref = moduleHref('votes')

  const beschluesse = $derived(data.beschluesse)
  const isAdmin = $derived(data.isAdmin)

  // Admin-only disposition data, grouped per resolution ([] for non-admins).
  const challengesByResolution = $derived.by(() => {
    const m = new Map<string, PageData['challenges'][number][]>()
    for (const c of data.challenges) {
      const list = m.get(c.resolutionId) ?? []
      list.push(c)
      m.set(c.resolutionId, list)
    }
    return m
  })

  // Per-row expandable challenge panel (form + admin disposition list).
  let expandedId = $state<string | null>(null)
  let grounds = $state('')
  let formError = $state<string | null>(null)
  let submitting = $state(false)
  // Disposition state, keyed by challenge id.
  let dispositionNotes = $state<Record<string, string>>({})
  let decidingId = $state<string | null>(null)
  let dispositionError = $state<string | null>(null)

  function togglePanel(id: string) {
    expandedId = expandedId === id ? null : id
    grounds = ''
    formError = null
    dispositionError = null
  }

  async function submitChallenge(resolutionId: string) {
    const v = validateChallengeGrounds(grounds)
    if (!v.ok) {
      formError = v.error
      return
    }
    const req = buildChallengePayload(resolutionId, grounds)
    submitting = true
    formError = null
    try {
      const res = await fetch(req.url, {
        method: req.method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(req.body),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null
        formError = body?.message ?? $t('minutes.objectionCouldNotBe')
        return
      }
      grounds = ''
      expandedId = null
      await invalidateAll()
    } catch {
      formError = $t('minutes.objectionCouldNotBe')
    } finally {
      submitting = false
    }
  }

  async function decideChallenge(
    resolutionId: string,
    challengeId: string,
    status: 'upheld' | 'dismissed',
  ) {
    const note = (dispositionNotes[challengeId] ?? '').trim()
    decidingId = challengeId
    dispositionError = null
    try {
      const res = await fetch(
        `/api/protocols/resolutions/${encodeURIComponent(resolutionId)}/challenges/${encodeURIComponent(challengeId)}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status, decision_note: note.length > 0 ? note : null }),
        },
      )
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null
        dispositionError = body?.message ?? $t('minutes.decisionCouldNotBe')
        return
      }
      await invalidateAll()
    } catch {
      dispositionError = $t('minutes.decisionCouldNotBe')
    } finally {
      decidingId = null
    }
  }

  const CHALLENGE_STATUS_LABELS: Record<string, string> = {
    open: $t('minutes.challengeOpen'),
    upheld: $t('minutes.challengeUpheld'),
    dismissed: $t('minutes.challengeDismissed'),
    withdrawn: $t('minutes.withdrawn'),
  }

  const OUTCOME_LABELS: Record<Entry['outcome'], string> = {
    passed: $t('members.adopted'),
    rejected: $t('members.rejected'),
    withdrawn: $t('protocols.withdrawn'),
    untallied: $t('members.noVote'),
  }

  interface Option {
    value: string
    label: string
  }
  // A value from the address that the list does not hold stays selected, as
  // unknown: the field must not read "all" while the list is filtered.
  function options(all: string, list: Option[], selected: string): Option[] {
    const known = !selected || list.some((o) => o.value === selected)
    const unknown = known ? [] : [{ value: selected, label: $t('status.unknown') }]
    return [{ value: '', label: all }, ...list, ...unknown]
  }

  const selects = $derived.by(() => {
    const outcomes = (Object.keys(OUTCOME_LABELS) as Entry['outcome'][])
      .filter((o) => o !== 'untallied' || data.hasUntallied)
      .map((o) => ({ value: o, label: OUTCOME_LABELS[o] }))
    const committees = data.committees.map((c) => ({ value: c.id, label: c.name }))
    const years = data.years.map((y) => ({ value: y, label: y }))
    const { committee, result, year } = data.filters
    return [
      { name: 'committee', label: $t('committee.kind.generic'), selected: committee, options: options($t('minutes.allCommittees'), committees, committee) },
      { name: 'result', label: $t('members.result'), selected: result, options: options($t('minutes.allResults'), outcomes, result) },
      { name: 'year', label: $t('minutes.year'), selected: year, options: options($t('minutes.allYears'), years, year) },
    ]
  })

  function pageHref(page: number): string {
    const query = new URLSearchParams(Object.entries(data.filters).filter(([, value]) => value))
    query.set('page', String(page))
    return `?${query}`
  }

  function fmtDate(iso: string): string {
    // iso is YYYY-MM-DD (already date-only from the DB).
    const [y, m, d] = iso.split('-')
    return `${d}.${m}.${y}`
  }

  // No count to show: nobody voted, or it was withdrawn before a count.
  function noCount(b: Entry): boolean {
    if (b.outcome === 'untallied') return true
    return b.outcome === 'withdrawn' && !((b.votesYes ?? 0) + (b.votesNo ?? 0) + (b.votesAbstain ?? 0))
  }

  function unanimous(b: Entry): boolean {
    // Acclamation rows carry NO tally (null, not 0) — a null tally can never
    // read as 'einstimmig'; those rows render the 'per Akklamation' pill instead.
    if (b.votesYes === null || b.votesNo === null || b.votesAbstain === null) return false
    return b.votesNo === 0 && b.votesAbstain === 0 && b.votesYes > 0
  }
</script>

<PageTitle title={$t('minutes.resolutions')} />

<div class="page">
  <header class="page-head">
    <div class="eyebrow">{$t('minutes.resolutionBook')}</div>
    <h1 class="display">{$t('minutes.resolutions')}</h1>
    <p class="page-sub">
      {$t('minutes.resolutionsFromPublishedMinutes')}
    </p>
  </header>

  {#if data.beschluesseUnavailable}
    <!-- Degraded load (#439, R28 review): the register query failed. Say so —
         the first-class empty state below would claim there are no Beschlüsse. -->
    <div class="empty-state" role="alert">
      <div class="glyph"><Icon name="clock" size={22} /></div>
      <div class="ttl">{$t('minutes.resolutionsCouldNotBe')}</div>
      <div class="sub">{$t('minutes.pleaseReloadPageLater')}</div>
    </div>
  {:else if data.available === 0}
    <div class="empty-state">
      <div class="glyph"><Icon name="check" size={22} /></div>
      <div class="ttl">{$t('minutes.noResolutionsYet')}</div>
      <div class="sub">
        {$t('minutes.adoptedMotionsResolutionsKept')}{#if votesHref}
          {$t('minutes.canFindRunningVotes')} <a href={votesHref}>{$t('nav.item.votes')}</a>.{/if}
      </div>
    </div>
  {:else}
    <form class="card card-pad filters no-print" method="GET" action="/beschluesse" role="search" data-sveltekit-keepfocus>
      <div class="field field-q">
        <label for="res-q">{$t('minutes.searchTerm')}</label>
        <input id="res-q" type="search" name="q" value={data.filters.q} />
      </div>
      {#each selects as select (select.name)}
        <div class="field">
          <label for="res-{select.name}">{select.label}</label>
          <select id="res-{select.name}" name={select.name}>
            {#each select.options as o (o.value)}
              <option value={o.value} selected={o.value === select.selected}>{o.label}</option>
            {/each}
          </select>
        </div>
      {/each}
      {#if data.filters.objections}
        <input type="hidden" name="objections" value={data.filters.objections} />
      {/if}
      <button type="submit" class="btn btn-primary">{$t('members.search')}</button>
    </form>

    <p class="found" role="status">
      {data.found === 1 ? $t('minutes.resolutionFound') : $t('minutes.resolutionsFound', { count: data.found })}
    </p>
    {#if data.filters.objections}
      <p class="objections-line">
        {$t('minutes.onlyWithOpenObjection')} <a class="line-link" href="/beschluesse">{$t('minutes.showAllResolutions')}</a>
      </p>
    {:else if data.objectionsNotice > 0}
      <p class="objections-line no-print">
        {$t('minutes.openObjectionsCount', { count: data.objectionsNotice })}
        <a class="line-link" href="/beschluesse?objections=open">{$t('minutes.showOpenObjections')}</a>
      </p>
    {/if}

    {#if data.found === 0}
      <div class="empty-state">
        <div class="glyph"><Icon name="search" size={22} /></div>
        <div class="ttl">{$t('minutes.noMatches')}</div>
        <div class="sub">
          {$t('minutes.noResolutionMatches')} <a class="line-link" href="/beschluesse">{$t('minutes.resetSearch')}</a>
        </div>
      </div>
    {:else}
      <div class="card tbl">
        <table class="table-cards">
          <thead>
            <tr>
              <th>{$t('minutes.resolutionNo')}</th>
              <th>{$t('minutes.subject')}</th>
              <th>{$t('minutes.committeeDate')}</th>
              <th>{$t('minutes.majority')}</th>
              <th>{$t('members.result')}</th>
              <th>{$t('minutes.objection')}</th>
            </tr>
          </thead>
          <tbody>
            {#each beschluesse as b (b.id)}
              {@const passed = b.outcome === 'passed'}
              <tr class={passed ? 'res-passed' : 'res-not-passed'}>
                <td class="mono td-nr" data-label={$t('minutes.resolutionNo')}>{b.nr}</td>
                <td class="td-subject" data-label={$t('minutes.subject')}>
                  <div class="res-text">{b.text}</div>
                  <div class="td-muted">
                    {#if data.hasMemberRole}
                      <a class="minutes-link" href="/members/committees/{b.committeeId}/protokolle/{b.protocolId}">{b.protocolTitle}</a>
                    {:else}
                      {b.protocolTitle}
                    {/if}
                  </div>
                </td>
                <td data-label={$t('minutes.committeeDate')}>
                  <span class="com-mono" style="--c-hue: {deriveHue(b.committeeId)};">
                    <span class="bar"></span>{b.committeeName}
                  </span>
                  <div class="mono td-muted td-date">{fmtDate(b.meetingDate)}</div>
                </td>
                <td data-label={$t('minutes.majority')}>
                  {#if noCount(b)}
                    <span aria-hidden="true">—</span>
                  {:else if b.adoptionMode === 'acclamation'}
                    <!-- Acclamation Beschluss: outcome declared by the chair, no tally
                         to show — never 'einstimmig', never a ja:nein:enthaltung line. -->
                    <span class="pill">{$t('minutes.byAcclamation')}</span>
                  {:else if passed && unanimous(b)}
                    <span class="pill pill-success">{$t('minutes.unanimous')}</span>
                  {:else}
                    <span class="mono td-muted">{b.votesYes}:{b.votesNo}:{b.votesAbstain}</span>
                  {/if}
                </td>
                <td data-label={$t('members.result')}>
                  <!-- The marks of an entry; a further pill goes here. -->
                  <div class="marks">
                    <Pill tone={passed ? 'success' : 'neutral'} icon={null}>{OUTCOME_LABELS[b.outcome]}</Pill>
                  </div>
                </td>
                <td data-label={$t('minutes.objection')}>
                  {#if b.result === 'passed' && (data.hasMemberRole || b.openChallengeCount > 0)}
                    <div class="td-challenge">
                      {#if b.openChallengeCount > 0}
                        <!-- Pill-icon contract (§16 finding 2): warn tone carries its
                             clock glyph so the badge stays tellable in cb-by mode. -->
                        <span class="pill pill-warn">
                          <Icon name="clock" size={11} />
                          {b.openChallengeCount === 1
                            ? $t('minutes.objectionOpen')
                            : $t('minutes.objectionsOpen', { count: b.openChallengeCount })}
                        </span>
                      {/if}
                      {#if data.hasMemberRole}
                        <button
                          type="button"
                          class="btn btn-ghost btn-sm"
                          aria-expanded={expandedId === b.id}
                          onclick={() => togglePanel(b.id)}
                        >
                          {$t('minutes.challenge')}
                        </button>
                      {/if}
                    </div>
                  {:else}
                    <span aria-hidden="true">—</span>
                  {/if}
                </td>
              </tr>
              {#if expandedId === b.id}
                <tr>
                  <td class="tbl-detail" colspan="6">
                    <!-- Member affordance: every authenticated member may file. -->
                    <div class="challenge-form">
                      <div class="detail-ttl">{$t('minutes.challengeResolution')}</div>
                      <p class="detail-sub">
                        {$t('minutes.objectionRecordedResolutionRegister')}
                      </p>
                      <textarea
                        class="grounds-input mono"
                        rows="4"
                        maxlength={CHALLENGE_GROUNDS_MAX}
                        placeholder={$t('minutes.reasonsObjection')}
                        aria-label={$t('minutes.reasons')}
                        bind:value={grounds}
                        disabled={submitting}
                      ></textarea>
                      <div class="form-foot">
                        <span class="mono td-muted">{$t('minutes.requiredAtMostCharacters', { v: CHALLENGE_GROUNDS_MAX })}</span>
                        <div class="form-actions">
                          <button type="button" class="btn btn-sm" onclick={() => togglePanel(b.id)}>
                            {$t('members.new.cancel')}
                          </button>
                          <button
                            type="button"
                            class="btn btn-primary btn-sm"
                            disabled={submitting}
                            onclick={() => submitChallenge(b.id)}
                          >
                            {submitting ? $t('minutes.submitting') : $t('minutes.submitObjection')}
                          </button>
                        </div>
                      </div>
                      {#if formError}
                        <p class="form-error" role="alert">{formError}</p>
                      {/if}
                    </div>

                    {#if isAdmin}
                      <!-- CouncilAdmin disposition controls — same gate as the page's
                           surroundings (votes/+page.server.ts:129); the data itself is
                           only loaded for admins in +page.server.ts. -->
                      {@const rowChallenges = challengesByResolution.get(b.id) ?? []}
                      <div class="disposition">
                        <div class="detail-ttl">{$t('minutes.decideObjections')}</div>
                        {#if data.challengesUnavailable}
                          <p class="form-error" role="alert">{$t('minutes.objectionsCouldNotBe')}</p>
                        {:else if rowChallenges.length === 0}
                          <p class="detail-sub">{$t('minutes.noObjectionsResolution')}</p>
                        {:else}
                          {#each rowChallenges as c (c.id)}
                            <div class="challenge-item">
                              <div class="challenge-meta mono td-muted">
                                <span>{c.raisedBy}</span>
                                <span>·</span>
                                <span>{$t('minutes.status', { status: CHALLENGE_STATUS_LABELS[c.status] ?? c.status })}</span>
                                {#if c.resolvedBy}
                                  <span>·</span>
                                  <span>{$t('minutes.decidedBy', { resolvedBy: c.resolvedBy })}</span>
                                {/if}
                              </div>
                              <div class="challenge-grounds">{c.grounds}</div>
                              {#if c.status === 'open'}
                                <div class="disposition-controls">
                                  <input
                                    type="text"
                                    class="note-input mono"
                                    placeholder={$t('minutes.noteDecisionOptional')}
                                    aria-label={$t('minutes.noteDecision')}
                                    bind:value={dispositionNotes[c.id]}
                                    disabled={decidingId === c.id}
                                  />
                                  <button
                                    type="button"
                                    class="btn btn-sm"
                                    disabled={decidingId === c.id}
                                    onclick={() => decideChallenge(b.id, c.id, 'upheld')}
                                  >
                                    {$t('minutes.uphold')}
                                  </button>
                                  <button
                                    type="button"
                                    class="btn btn-sm"
                                    disabled={decidingId === c.id}
                                    onclick={() => decideChallenge(b.id, c.id, 'dismissed')}
                                  >
                                    {$t('minutes.reject')}
                                  </button>
                                </div>
                              {/if}
                            </div>
                          {/each}
                          {#if dispositionError}
                            <p class="form-error" role="alert">{dispositionError}</p>
                          {/if}
                        {/if}
                      </div>
                    {/if}
                  </td>
                </tr>
              {/if}
            {/each}
          </tbody>
        </table>
      </div>

      <p class="tbl-foot mono">{$t('minutes.majorityFormatYesNo')}</p>

      {#if data.pages > 1}
        <nav class="pager" aria-label={$t('minutes.pages')}>
          {#if data.page > 1}
            <a class="btn btn-sm" href={pageHref(data.page - 1)}>{$t('minutes.previousPage')}</a>
          {/if}
          <span>{$t('minutes.pageOf', { page: data.page, pages: data.pages })}</span>
          {#if data.page < data.pages}
            <a class="btn btn-sm" href={pageHref(data.page + 1)}>{$t('minutes.nextPage')}</a>
          {/if}
        </nav>
      {/if}
    {/if}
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
    text-decoration: underline;
  }

  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 12px;
  }
  .field {
    display: grid;
    gap: 4px;
    font-size: 12px;
    color: var(--ink-muted);
  }
  .field-q {
    flex: 1 1 240px;
  }
  .field input,
  .field select {
    min-width: 0;
    border: 1px solid var(--input);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ink);
    font-size: 13px;
    padding: 7px 10px;
  }
  .found {
    margin: 12px 0 8px;
    font-size: 12.5px;
    color: var(--ink-muted);
  }
  .objections-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 8px;
    margin: 0 0 8px;
    font-size: 12.5px;
    color: var(--ink);
  }
  .line-link {
    color: var(--accent-ink);
    text-decoration: underline;
  }

  .tbl {
    overflow-x: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
    color: var(--ink);
  }
  th {
    text-align: left;
    padding: 9px 12px;
    background: var(--surface-2);
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 500;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-muted);
  }
  td {
    padding: 11px 12px;
    vertical-align: top;
  }
  tbody tr {
    border-top: 1px solid var(--border);
  }

  /* Passed stands out: bold, full text colour. Not passed reads as not passed:
     normal weight in the faded colour (its contrast is measured in
     beschluesse-render.test.ts). The colour, never the opacity of the row. */
  .res-passed .res-text {
    color: var(--ink);
    font-weight: 700;
  }
  .res-not-passed {
    color: var(--ink-muted);
  }
  .res-not-passed .res-text {
    font-weight: 400;
  }
  .res-not-passed .pill,
  .res-not-passed :global(.pill),
  .res-not-passed .com-mono {
    color: var(--ink-muted);
  }

  .td-subject {
    width: 40%;
    overflow-wrap: anywhere;
  }
  .td-muted {
    color: var(--ink-muted);
    font-size: 12px;
  }
  .minutes-link {
    color: inherit;
    text-decoration: underline;
  }
  .td-nr {
    font-size: 11.5px;
    font-weight: 500;
    white-space: nowrap;
  }
  .td-date {
    margin-top: 2px;
  }
  .marks {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .td-challenge {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
  .td-challenge .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .pager {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    margin-top: 12px;
    font-size: 12.5px;
    color: var(--ink-muted);
  }

  /* Phones: 44 x 44 touch targets (operator rule below 640 px). */
  @media (max-width: 639.98px) {
    .td-subject {
      width: auto;
    }
    .field {
      flex: 1 1 100%;
    }
    .field input,
    .field select,
    .filters .btn,
    .pager .btn,
    .line-link,
    .minutes-link {
      min-height: var(--touch-target-min);
    }
    .line-link,
    .minutes-link {
      display: inline-flex;
      align-items: center;
    }
  }

  /* Expanded challenge panel (member form + admin disposition list). */
  .tbl-detail {
    background: var(--surface-2);
    padding: 14px 16px;
  }
  .tbl-detail .disposition {
    margin-top: 16px;
  }
  .detail-ttl {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink);
  }
  .detail-sub {
    color: var(--ink-muted);
    font-size: 12px;
    margin-top: 2px;
  }
  .challenge-form {
    display: grid;
    gap: 8px;
    max-width: 640px;
  }
  .grounds-input,
  .note-input {
    width: 100%;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--paper);
    color: var(--ink);
    font-size: 12.5px;
    padding: 8px 10px;
    resize: vertical;
  }
  .form-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .form-actions {
    display: flex;
    gap: 8px;
  }
  .form-error {
    color: var(--rust-ink, #b23a2f);
    font-size: 12px;
  }

  .disposition {
    display: grid;
    gap: 10px;
    max-width: 640px;
  }
  .challenge-item {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--paper);
    padding: 10px 12px;
    display: grid;
    gap: 6px;
  }
  .challenge-meta {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    font-size: 11px;
  }
  .challenge-grounds {
    font-size: 12.5px;
    white-space: pre-wrap;
  }
  .disposition-controls {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .disposition-controls .note-input {
    flex: 1 1 220px;
    width: auto;
  }

  /* Committee monogram chip (com-mono) — not in app.css; ported from the
     bundle. A coloured bar + the committee name, hue from committee-color.ts. */
  .com-mono {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--ink-2);
  }
  .res-not-passed .com-mono .bar,
  :global(.dark) .res-not-passed .com-mono .bar {
    background: var(--ink-faint);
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

  .tbl-foot {
    margin-top: 10px;
    font-size: 11px;
    color: var(--ink-faint);
  }
</style>
