<script lang="ts">
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { lang, t } from '$lib/i18n'
  import { page } from '$app/state'
  import { goto, invalidateAll } from '$app/navigation'
  import { onMount, untrack } from 'svelte'
  import { currentIntlTag } from '$lib/i18n/format'
  import AdminLevelPanel, { type AdminInput } from '$lib/components/members/AdminLevelPanel.svelte'
  import BulkEndDialog, { type BulkEndInput } from '$lib/components/members/BulkEndDialog.svelte'
  import GrantPanel from '$lib/components/members/GrantPanel.svelte'
  import TermBadge from '$lib/components/members/TermBadge.svelte'
  import VotingToggle, { type VotingInput } from '$lib/components/members/VotingToggle.svelte'
  import { BUTTON, answerText } from '$lib/components/members/member-answers'
  import { leaveForStepUp, takeKept, toUrl } from '$lib/components/members/step-up-return'
  import { termState } from '$lib/components/members/term-state'

  let { data, navigate = toUrl }: { data: PageData; navigate?: (url: string) => void } = $props()

  const uid = $props.id()

  // The "all" chip is a sentinel the filter compares with; its text is the catalogue's.
  const ALL = '\u0000all'
  let roleFilter = $state<string>(ALL)
  let selected = $state<PageData['members'][number] | null>(null)

  // The command palette links a person as /members?member=<handle>: open that person's panel. A handle
  // that is not in this caller's list (a person they may not see) opens nothing. Only a navigation runs
  // this; a refresh of the page data does not reopen a panel the person has closed.
  $effect(() => {
    const handle = page.url.searchParams.get('member')
    if (handle) selected = untrack(() => data.members).find((m) => m.id === handle) ?? null
  })

  // ── Member administration (kernel roster) ─────────────────────────────────
  // The server reads a person's data when the address names them, so choosing a person puts them there. Without that data the panel is as it was.
  const detail = $derived(data.memberAdmin && selected && data.memberDetail?.handle === selected.id ? data.memberDetail : null)
  const STAY = { replaceState: true, noScroll: true, keepFocus: true }

  interface Kept {
    handle: string
    vote?: VotingInput & { membershipId: string }
    grant?: { id: string }
    admin?: AdminInput
    bulk?: BulkEndInput
    /** set when the trip was signing in again, not the second factor */
    viaConfirm?: boolean
  }
  // what came back from the second factor, for the panels of that one person
  let resume = $state<Kept | null>(null)
  let bulk = $state<{ preselected: string[]; initial?: BulkEndInput; back?: boolean | 'confirm' } | null>(null)
  let notices = $state<string[]>([])

  const resumed = $derived(resume !== null && resume.handle === selected?.id ? resume : null)
  // A record parked before 1911 (a superseded or withdrawn one, roster_change) was never held: the committee history leaves it out, and so does this list.
  const tenures = $derived((detail?.tenures ?? []).filter((x) => !(x.closed && x.startsOn < '1911-01-01')))
  const endable = $derived(tenures.filter((x) => x.canEnd).map((x) => ({ tenureId: x.id, office: x.office, name: selected?.name ?? '' })))

  function forget() {
    resume = null
    bulk = null
    notices = []
  }

  function select(m: PageData['members'][number]) {
    forget()
    selected = m
    if (data.memberAdmin) void goto(`/members?member=${encodeURIComponent(m.id)}`, STAY)
  }

  function close() {
    forget()
    selected = null
    if (data.memberAdmin && page.url.searchParams.has('member')) void goto('/members', STAY)
  }

  function stepUp(kept: Omit<Kept, 'handle'>, via?: 'confirm') {
    if (!selected) return
    leaveForStepUp('member', { handle: selected.id, ...kept }, `/members?member=${encodeURIComponent(selected.id)}`, navigate, via)
  }

  async function changed(said: string[]) {
    bulk = null
    notices = said
    await invalidateAll()
  }

  onMount(() => {
    if (data.roster !== 'kernel') return
    const kept = takeKept<Kept>('member')
    if (kept === null) return
    resume = kept
    notices = [$t('members.admin.detail.step_up_back')]
    if (kept.bulk) bulk = { preselected: [], initial: kept.bulk, back: kept.viaConfirm ? 'confirm' : true }
  })

  const day = (iso: string): string => new Date(iso).toLocaleDateString(currentIntlTag(), { day: '2-digit', month: '2-digit', year: 'numeric' })

  // design roleHue (contracts.jsx): role-tag accent per friendly role.
  // Keyed by the label the server sends (member-view.ts), which is in the person's language.
  const roleHue: Record<string, number> = {
    [$t('auth.roleLabel.vorstand')]: 300,
    [$t('auth.roleLabel.council-admin')]: 330,
    [$t('error.role.finance')]: 52,
    [$t('member.roleAdmin')]: 29,
    [$t('member.roleItTeam')]: 205,
    [$t('auth.roleLabel.member')]: 252,
  }

  const allRoles = $derived([ALL, ...new Set(data.members.flatMap((m) => m.roles))])
  const shown = $derived(
    roleFilter === ALL ? data.members : data.members.filter((m) => m.roles.includes(roleFilter)),
  )

  function initials(name: string): string {
    return name
      .split(/\s+/)
      // the mark that tells namesakes apart, "(#K7QD)", is no word of the name
      .filter((p) => !p.startsWith('(#'))
      .slice(0, 2)
      .map((p) => p[0] ?? '')
      .join('')
      .toUpperCase()
  }

  async function toggleEnabled(handle: string, enabled: boolean) {
    // #208: only update the row after the PATCH actually succeeds — otherwise a
    // failed request would leave the UI showing a state the server never took.
    const res = await fetch(`/api/members/${handle}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
    if (!res.ok) {
      // the kernel roster says why it refused; the app's roster keeps the one sentence
      alert(data.roster === 'kernel' ? answerText(res.status, await res.json().catch(() => ({})), $t, $t('members.personSStatusCould')) : $t('members.personSStatusCould'))
      return
    }
    const m = data.members.find((x) => x.id === handle)
    if (m) m.enabled = enabled
  }
</script>

<PageTitle title={$t('nav.item.members')} />

<div class="page-head">
  <div>
    <div class="eyebrow">{$t('nav.section.administration')}</div>
    <h1 class="page-title">{$t('nav.item.members')}</h1>
    <div class="page-sub">
      {data.members.length === 1 ? $t('members.countPerson', { count: 1 }) : $t('members.countPeople', { count: data.members.length })}
    </div>
  </div>
</div>

{#if data.canInvite}
  <p class="mb-3 flex flex-wrap gap-x-4 text-base" lang={$lang}>
    <a class="{BUTTON} inline-flex items-center underline" href="/members/invite">{$t('members.admin.invite.title')}</a>
    <a class="{BUTTON} inline-flex items-center underline" href="/members/pending">{$t('members.admin.invite.openInvitations')}</a>
  </p>
{/if}

{#if data.isAdmin}
  <div class="filter-row">
    {#each allRoles as r (r)}
      <button class="chip" class:active={roleFilter === r} onclick={() => (roleFilter = r)}>{r === ALL ? $t('tasks.all') : r}</button>
    {/each}
  </div>
{/if}

{#if shown.length === 0}
  <div class="empty-state">
    <div class="ttl">{$t('members.noMembers')}</div>
    <div class="sub">{$t('members.asSoonAsPeople')}</div>
  </div>
{:else}
  <ul class="member-list">
    {#each shown as m (m.id)}
      <li class="member-row" class:disabled={!m.enabled}>
        <button class="member-main" onclick={() => select(m)}>
          <span class="mav">{initials(m.name)}</span>
          <span class="who">
            <span class="member-name">{m.name}</span>
            {#if m.email}<span class="member-email">{m.email}</span>{/if}
          </span>
          <span class="role-tags">
            {#each m.roles as r (r)}
              <span class="role-tag" style="--c-hue: {roleHue[r] ?? 252};">{r}</span>
            {/each}
          </span>
          {#if data.isAdmin}
            <span class="status mono" class:off={!m.enabled} lang={$lang}>{m.enabled ? $t('members.status.active') : $t('members.status.inactive')}</span>
          {/if}
        </button>
        {#if data.isAdmin && data.mayToggle !== false}
          <label class="toggle" lang={$lang}>
            <input
              type="checkbox"
              aria-label={`${$t('members.accountActive')}: ${m.name}`}
              aria-describedby={m.locked ? `${uid}-lock-${m.id}` : undefined}
              disabled={m.locked !== undefined}
              checked={m.enabled}
              onchange={(e) => toggleEnabled(m.id, (e.currentTarget as HTMLInputElement).checked)}
            />
            {$t('members.accountActive')}
          </label>
          {#if m.locked}
            <span id={`${uid}-lock-${m.id}`} class="w-full text-right text-xs text-ink-muted" lang={$lang}>{m.locked === 'own' ? $t('api.ownAccountCannotBe') : $t('api.noPermissionAccount')}</span>
          {/if}
        {/if}
      </li>
    {/each}
  </ul>
{/if}

{#if selected}
  <button class="scrim" aria-label={$t('palette.hint.close')} onclick={close}></button>
  <aside class="detail-slideover" aria-label={$t('members.memberDetails')}>
    <button class="close" onclick={close} aria-label={$t('palette.hint.close')}>✕</button>
    <div class="detail-head">
      <span class="mav lg">{initials(selected.name)}</span>
      <div>
        <h3>{selected.name}</h3>
        {#if selected.email}<div class="member-email">{selected.email}</div>{/if}
      </div>
    </div>

    <div class="role-tags">
      {#each selected.roles as r (r)}
        <span class="role-tag" style="--c-hue: {roleHue[r] ?? 252};">{r}</span>
      {/each}
    </div>

    {#if selected.scopes.length}
      <div class="block">
        <div class="block-label mono">{$t('members.permissions')}</div>
        <div class="scope-pills">
          {#each selected.scopes as s (s)}
            <span class="scope-pill">{s}</span>
          {/each}
        </div>
      </div>
    {/if}

    {#if selected.memberships.length}
      <div class="block">
        <div class="block-label mono">{$t('nav.item.committees')}</div>
        {#each selected.memberships as ms (ms.ou_key)}
          <div class="ms-row">
            <span>{ms.gremium_or_referat_name}</span>
            <span class="mono ms-meta">{ms.role}{#if ms.term} · {ms.term}{/if}</span>
          </div>
        {/each}
      </div>
    {/if}

    {#if data.memberAdmin && data.detailFailed}
      <p class="block text-sm text-rust" role="alert">{$t('members.admin.detail.load_failed')}</p>
    {:else if data.memberAdmin && data.memberDetail === null && page.url.searchParams.get('member') === selected.id}
      <p class="block text-sm text-ink-muted" role="status">{$t('members.admin.detail.not_shown')}</p>
    {/if}
    {#if detail}
      {#each notices as notice (notice)}
        <p class="block text-sm text-ink-muted" role="status">{notice}</p>
      {/each}
      {#key resumed}
        <div class="block">
          <div class="block-label mono">{$t('members.admin.detail.terms.title')}</div>
          {#if tenures.length === 0}
            <p class="text-sm text-ink-muted">{$t('members.admin.detail.terms.none')}</p>
          {/if}
          <ul class="flex flex-col gap-3">
            {#each tenures as x (x.id)}
              {@const state = termState(x)}
              {@const end = x.endedOn ?? x.plannedEndOn}
              <li class="flex flex-col gap-1 border-b border-border pb-2">
                <span class="text-sm font-medium break-words">{x.office} · {x.unitName}</span>
                <span class="text-sm text-ink-muted">
                  {end ? $t('members.admin.detail.terms.range', { from: day(x.startsOn), to: day(end) }) : $t('members.admin.detail.since', { date: day(x.startsOn) })}
                </span>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <TermBadge
                    startsOn={x.startsOn}
                    plannedEndOn={x.plannedEndOn}
                    endedOn={x.endedOn}
                    graceDays={x.graceDays}
                    live={x.live}
                    closed={x.closed}
                    name={x.office}
                    onEndNow={x.canEnd ? () => (bulk = { preselected: [x.id] }) : undefined}
                  />
                  {#if x.canEnd && (state === 'active' || state === 'pending')}
                    <button
                      type="button"
                      class="rounded-md border border-border px-3 text-sm font-medium hover:bg-surface-2 {BUTTON}"
                      aria-label={state === 'pending'
                        ? $t('members.admin.detail.terms.withdraw_of', { name: x.office })
                        : $t('members.admin.detail.terms.end_of', { name: x.office })}
                      onclick={() => (bulk = { preselected: [x.id] })}
                    >
                      {state === 'pending' ? $t('members.admin.detail.terms.withdraw') : $t('members.admin.detail.terms.end')}
                    </button>
                  {/if}
                </div>
              </li>
            {/each}
          </ul>
        </div>

        {#if detail.memberships.length > 0}
          <div class="block">
            <div class="block-label mono">{$t('members.admin.committee.col_voting')}</div>
            {#each detail.memberships as ms (ms.id)}
              <div class="flex flex-col gap-1 border-b border-border py-2">
                <span class="text-sm font-medium break-words">{ms.unitName}</span>
                <VotingToggle
                  membershipId={ms.id}
                  voting={ms.voting}
                  unitName={ms.unitName}
                  canManage={ms.canManage}
                  ownVote={ms.ownVote}
                  initial={resumed?.vote?.membershipId === ms.id ? resumed.vote : undefined}
                  cameBack={resumed?.vote?.membershipId === ms.id}
                  onChanged={changed}
                  onStepUp={(input) => stepUp({ vote: { membershipId: ms.id, ...input } })}
                />
              </div>
            {/each}
          </div>
        {/if}

        <div class="block">
          <GrantPanel
            grants={detail.grants}
            truncated={detail.truncated}
            initial={resumed?.grant}
            cameBack={resumed?.grant === undefined ? false : resumed.viaConfirm ? 'confirm' : true}
            onChanged={changed}
            onStepUp={(grant, via) => stepUp({ grant }, via)}
          />
        </div>
        <div class="block">
          <AdminLevelPanel
            handle={detail.handle}
            admins={detail.admins}
            appoint={detail.appoint}
            initial={resumed?.admin}
            cameBack={resumed?.admin !== undefined}
            onChanged={changed}
            onStepUp={(admin) => stepUp({ admin })}
          />
        </div>
      {/key}
    {/if}
  </aside>
  {#if detail && bulk}
    <BulkEndDialog
      holders={endable}
      preselected={bulk.preselected}
      initial={bulk.initial}
      cameBack={bulk.back ?? false}
      onClose={() => (bulk = null)}
      onDone={changed}
      onStepUp={(input, via) => stepUp({ bulk: input }, via)}
    />
  {/if}
{/if}

<style>
  /* Generic primitives (.eyebrow, .mono, .empty-state) come from app.css; all
     values resolve to design tokens so .dark auto-switches. */
  .page-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    margin-bottom: 22px;
    gap: 20px;
    flex-wrap: wrap;
  }
  .page-title {
    font-family: var(--font-display);
    font-size: 30px;
    font-weight: 500;
    letter-spacing: -0.015em;
    line-height: 1.1;
  }
  .page-sub {
    color: var(--ink-muted);
    font-size: 13.5px;
    margin-top: 6px;
  }

  .filter-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 18px;
  }
  .chip {
    appearance: none;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--ink-2);
    border-radius: 999px;
    padding: 6px 14px;
    min-height: 32px;
    font-size: 12.5px;
    cursor: pointer;
  }
  .chip.active {
    background: var(--accent-soft);
    color: var(--accent-ink);
    border-color: transparent;
  }
  /* Phones: a filter chip is a 44 px touch target (operator rule below 640 px). */
  @media (max-width: 639.98px) {
    .chip {
      min-height: var(--touch-target-min);
      min-width: var(--touch-target-min);
    }
  }

  .member-list {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
    background: var(--surface);
  }
  .member-row {
    display: flex;
    /* the reason of a locked switch takes a line of its own: beside the switch it pushes the person out of a narrow row */
    flex-wrap: wrap;
    align-items: center;
    gap: 0 14px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--border);
  }
  .member-row:last-child {
    border-bottom: none;
  }
  .member-row.disabled {
    opacity: 0.55;
  }
  .member-main {
    appearance: none;
    background: none;
    border: none;
    cursor: pointer;
    text-align: left;
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: 32px minmax(0, 1.4fr) minmax(0, 1.4fr) auto;
    gap: 14px;
    align-items: center;
    min-height: 44px;
    color: var(--ink);
  }
  .mav {
    display: inline-grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--surface-3);
    color: var(--ink-2);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    flex-shrink: 0;
  }
  .mav.lg {
    width: 44px;
    height: 44px;
    font-size: 14px;
  }
  .who {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .member-name {
    font-weight: 500;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .member-email {
    color: var(--ink-muted);
    font-size: 11.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .role-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .role-tag {
    font-size: 10.5px;
    line-height: 1;
    padding: 4px 8px;
    border-radius: 999px;
    background: oklch(95% 0.04 var(--c-hue, 252));
    color: oklch(40% 0.13 var(--c-hue, 252));
    white-space: nowrap;
  }
  :global(.dark) .role-tag {
    background: oklch(30% 0.06 var(--c-hue, 252));
    color: oklch(82% 0.12 var(--c-hue, 252));
  }
  .status {
    font-size: 10.5px;
    color: var(--ink-2);
    justify-self: end;
  }
  .status.off {
    color: var(--ink-faint);
  }
  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--ink-muted);
    min-height: 44px;
    cursor: pointer;
    white-space: nowrap;
  }

  .scrim {
    position: fixed;
    inset: 0;
    background: oklch(20% 0 0 / 0.35);
    border: none;
    cursor: pointer;
    z-index: 40;
  }
  .detail-slideover {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    width: min(420px, 92vw);
    background: var(--surface);
    border-left: 1px solid var(--border);
    /* Borders stay put while the panel scrolls: nothing passes under the status bar or the home indicator. */
    border-top: env(safe-area-inset-top, 0px) solid transparent;
    border-bottom: env(safe-area-inset-bottom, 0px) solid transparent;
    padding: 24px calc(24px + env(safe-area-inset-right, 0px)) 24px 24px;
    overflow-y: auto;
    z-index: 41;
    box-shadow: -12px 0 32px oklch(20% 0 0 / 0.12);
  }
  .close {
    position: absolute;
    top: 16px;
    right: calc(16px + env(safe-area-inset-right, 0px));
    appearance: none;
    background: none;
    border: none;
    font-size: 16px;
    color: var(--ink-muted);
    cursor: pointer;
    width: 44px;
    height: 44px;
  }
  .detail-head {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 16px;
  }
  .detail-head h3 {
    font-family: var(--font-display);
    font-size: 19px;
    font-weight: 500;
    margin: 0;
  }
  .block {
    margin-top: 20px;
  }
  .block-label {
    font-size: 10px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-muted);
    margin-bottom: 8px;
  }
  .scope-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .scope-pill {
    font-size: 11.5px;
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent-ink);
  }
  .ms-row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    padding: 8px 0;
    border-bottom: 1px solid var(--border);
    font-size: 13px;
  }
  .ms-row:last-child {
    border-bottom: none;
  }
  .ms-meta {
    font-size: 11px;
    color: var(--ink-muted);
    white-space: nowrap;
  }
</style>
