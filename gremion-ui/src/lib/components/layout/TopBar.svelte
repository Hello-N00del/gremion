<script lang="ts">
  import { page } from '$app/state'
  import { onMount } from 'svelte'
  import Icon from '$lib/components/ui/Icon.svelte'
  import { themeMode } from '$lib/stores/theme'
  import { t } from '$lib/i18n'
  import { resolveBrand, type Brand } from '$lib/brand'
  import { committeesTerm, crumbsFor, type CrumbLinks, type CrumbOverrides } from './crumbs'
  import { INSTANCE_STATE_META, instanceReady, type InstanceState } from '$lib/instance-status'
  import CommandPalette from '$lib/components/CommandPalette.svelte'
  import type { NavItem } from './nav-schema'
  import type { Snippet } from 'svelte'
  import type { TopbarModuleSlot } from './topbar-slot'

  // Tenant brand (v4 re-audit slice 10) — prop-drilled from AppShell; canonical
  // defaults back-fill so the breadcrumb root never renders blank. `nav` is the
  // role-filtered tree the command palette searches over (PAGE_ACCESS-gated
  // upstream in +layout.server.ts, so it can't surface forbidden pages).
  let {
    brand: brandProp,
    nav = [],
    unread = 0,
    leading,
    bodyContext,
    modules,
    lang
  }: {
    brand?: Partial<Brand> | null
    nav?: NavItem[]
    unread?: number
    /** TASK-208: the leading-edge slot (AppShell's hamburger, below 768 px). */
    leading?: Snippet
    /** TASK-208: the body-context slot (the body switcher, TASK-115). */
    bodyContext?: Snippet
    /** TASK-208: module-supplied chips, live-call indicator and bell (topbar-slot.ts). */
    modules?: TopbarModuleSlot
    /** The language of the bar's own controls when it differs from the page's (WCAG 3.1.2); unset: the page's. */
    lang?: string
  } = $props()
  let brand = $derived(resolveBrand(brandProp))
  let themeLabel = $derived($themeMode === 'dark' ? $t('topbar.theme.toLight') : $t('topbar.theme.toDark'))
  // (open-core carve) `unread` is still accepted from AppShell for prop-shape
  // stability but no longer drives a bell badge here — the messages module owns
  // the notification surface and reintroduces it via a registered topbar slot.
  void unread

  // Command palette (⌘K / Ctrl-K). Opens globally; the search field is also a
  // button so it's reachable by pointer + keyboard without the shortcut.
  let paletteOpen = $state(false)

  function onGlobalKeydown(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault()
      paletteOpen = !paletteOpen
    }
  }

  onMount(() => {
    window.addEventListener('keydown', onGlobalKeydown)
    return () => window.removeEventListener('keydown', onGlobalKeydown)
  })

  // Pages can supply per-segment overrides (typically to substitute a UUID
  // segment with a friendly entity name) by returning `crumbOverrides` from
  // their server load. A `null`/empty value drops the segment entirely.
  // Example: `crumbOverrides: { [params.id]: committee.name, committees: null }`
  let overrides = $derived(
    (page.data as { crumbOverrides?: CrumbOverrides }).crumbOverrides ?? {}
  )

  // Where the names lead: the root layout names the pages above this one that the person may open (crumbPages),
  // and a page says so itself where a name belongs to another page than its segment (crumbLinks).
  let crumbData = $derived(page.data as { crumbPages?: readonly string[]; crumbLinks?: CrumbLinks })

  // #289 (HANDOVER-v8 Part F): the per-tenant term-map (page.data.terms). The
  // 'committees' breadcrumb re-terms (Gremien → Ausschüsse for a Gemeinderat);
  // StuRa tenant #1 has no override so termFor falls back to the literal.
  let terms = $derived(
    (page.data as { terms?: Record<string, string> | null }).terms ?? undefined
  )

  // #264 (HANDOVER-v8 Part C): the instance convergence badge. Shown ONLY when the
  // instance is not fully converged (provisioning/degraded/failed); a ready
  // instance (the normal case for tenant #1) renders no badge. Click → Systemstatus.
  let instanceState = $derived(
    (page.data as { instanceState?: InstanceState }).instanceState ?? 'ready'
  )
  let instanceMeta = $derived(INSTANCE_STATE_META[instanceState] ?? INSTANCE_STATE_META.ready)
  let showInstanceBadge = $derived(!instanceReady(instanceState))

  // On the dashboard the start page's name is the current page, so it is no link.
  let atStart = $derived(page.url.pathname === '/')

  // The section names: the folder names in the bar's language (crumbs.<segment>), the page's overrides, and never a
  // raw id (see ./crumbs.ts).
  let crumbs = $derived(
    crumbsFor({
      pathname: page.url.pathname,
      routeId: page.route?.id,
      params: page.params,
      overrides,
      pages: crumbData.crumbPages,
      links: crumbData.crumbLinks,
      terms,
      translate: $t,
    })
  )
</script>

<header class="topbar">
  {@render leading?.()}

  <!-- Breadcrumbs (mono / uppercase, per chrome.jsx .crumbs) -->
  <!-- The nav's own label and the section names are chrome (the bar's language, crumbs.<segment>); the brand is a
       product name, marked German where the bar's language differs from the page's. -->
  <!-- A name is a link only where crumbsFor gives it an address; the links are plain anchors, so the router handles
       them like any other (a page that warns before leaving still does). -->
  <nav class="crumbs" {lang} aria-label={$t('topbar.breadcrumb')}>
    <ol>
      <li>
        {#if atStart}
          <span class="root last" aria-current="page" lang={lang ? 'de' : undefined}>{brand.product}</span>
        {:else}
          <a href="/" class="root" lang={lang ? 'de' : undefined}>{brand.product}</a>
        {/if}
      </li>
      {#each crumbs as crumb, i (i)}
        <li class:mid={i < crumbs.length - 1}>
          <span class="sep" aria-hidden="true">/</span>
          {#if crumb.href}
            <a href={crumb.href} title={crumb.name}>{crumb.name}</a>
          {:else}
            <span
              class="name"
              class:last={i === crumbs.length - 1}
              aria-current={crumb.current ? 'page' : undefined}
              title={crumb.name}>{crumb.name}</span>
          {/if}
        </li>
      {/each}
    </ol>
  </nav>

  {#if bodyContext}
    <div class="topbar-body-context">{@render bodyContext()}</div>
  {/if}

  <!-- Search affordance — opens the ⌘K command palette -->
  <button
    type="button"
    class="search"
    onclick={() => (paletteOpen = true)}
    {lang}
    aria-label={$t('topbar.palette.open')}
    aria-haspopup="dialog"
  >
    <Icon name="search" size={14} aria-hidden="true" />
    <span>{$t('topbar.search.hint')}</span>
    <span class="k" aria-hidden="true">⌘ K</span>
  </button>

  <CommandPalette bind:open={paletteOpen} {nav} {lang} unitsLabel={committeesTerm(terms) ?? undefined} />

  <!-- #264: instance convergence badge — only when NOT fully converged. -->
  {#if showInstanceBadge}
    <a
      href="/systemstatus"
      class="topbar-status inst"
      class:danger={instanceMeta.tone === 'danger'}
      {lang}
      title={$t('topbar.instance.title')}
    >
      <Icon name={instanceMeta.icon} size={11} aria-hidden="true" />
      <span class="inst-txt">{$t('topbar.instanceState', { label: instanceMeta.label })}</span>
    </a>
  {/if}

  <!-- (open-core carve) The CALL·LIVE / Matrix status chips and the /messages
       notification bell belong to the messages/video module; a module hands
       them in through the topbarModuleSlot contract (topbar-slot.ts), and the
       TopBar owns where they sit and what happens to them below 768 px. -->
  {#if modules?.chips}
    <div class="topbar-chips nav-column-only" data-topbar-slot="chips">{@render modules.chips()}</div>
  {/if}
  {#if modules?.liveCall}
    <div class="topbar-live" data-topbar-slot="liveCall">{@render modules.liveCall()}</div>
  {/if}
  {#if modules?.bell}
    <div class="topbar-bell" data-topbar-slot="bell">{@render modules.bell()}</div>
  {/if}

  <!-- Theme toggle (below 768 px it lives in the navigation drawer) -->
  <button
    type="button"
    class="icon-btn nav-column-only"
    onclick={() => themeMode.set($themeMode === 'dark' ? 'light' : 'dark')}
    {lang}
    aria-label={themeLabel}
    aria-pressed={$themeMode === 'dark'}
    title={themeLabel}
  >
    <Icon name={$themeMode === 'dark' ? 'sun' : 'moon'} size={16} />
  </button>

  <!-- Logout -->
  <form method="POST" action="/auth/logout" class="logout nav-column-only">
    <button type="submit" class="icon-btn" {lang} aria-label={$t('topbar.logout')} title={$t('topbar.logout')}>
      <Icon name="log-out" size={16} />
    </button>
  </form>
</header>

<style>
  .topbar {
    min-height: 56px;
    flex-shrink: 0;
    border-bottom: 1px solid var(--border);
    background: var(--surface);
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 0 24px;
    min-width: 0;
  }
  .crumbs {
    font-family: var(--font-mono);
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-muted);
    flex-shrink: 1;
    min-width: 0;
  }
  .crumbs ol {
    display: flex;
    align-items: center;
    /* TASK-208: the names wrap rather than clip (320 px reflow, SC 1.4.12). */
    flex-wrap: wrap;
    column-gap: 8px;
    row-gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .crumbs li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* The path gives way before the search field does. A name between the start page and the last one starts small and
     grows into the free room, so it is cut with an ellipsis (whole in the title and for screen readers) before
     anything wraps; a path too deep even for that goes to a second line. */
  .crumbs li.mid {
    flex: 1 1 6ch;
    max-width: max-content;
  }
  .crumbs li.mid > :not(.sep) {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* The last name takes the free room first, so the current page stays readable. */
  .crumbs li:last-child:not(:first-child) {
    flex: 1000 1 12ch;
    max-width: max-content;
  }
  .crumbs .sep {
    color: var(--ink-faint);
  }
  .crumbs a {
    color: var(--ink-muted);
    text-decoration: none;
    transition: color var(--d-fast) var(--e-out);
  }
  .crumbs a:hover,
  .crumbs a:focus-visible {
    color: var(--ink);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .crumbs .last {
    color: var(--ink);
  }
  /* The current page differs from a link by its weight too, not by colour alone. */
  .crumbs [aria-current='page'] {
    font-weight: 600;
  }
  /* Phones (below 640 px): a link in the path is a 44 x 44 touch target (operator rule). The bar is 56 px high, so
     the taller link does not grow it. */
  @media (max-width: 639.98px) {
    .crumbs a {
      display: inline-flex;
      align-items: center;
      min-height: var(--touch-target-min);
      min-width: var(--touch-target-min);
    }
  }
  .search {
    margin-left: auto;
    max-width: 260px;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-radius: var(--r-sm);
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--ink-muted);
    white-space: nowrap;
    overflow: hidden;
    /* button reset — .search used to be a <div> */
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: border-color var(--d-fast) var(--e-out);
  }
  .search:hover {
    border-color: var(--border-strong);
    color: var(--ink-2);
  }
  .search > span {
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 12.5px;
  }
  .search .k {
    margin-left: auto;
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: 10px;
    padding: 1px 5px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 3px;
  }
  .topbar-status {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 9px;
    border-radius: 100px;
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--ink-muted);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-weight: 500;
    background: var(--surface-2);
    border: 1px solid var(--border);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .topbar-status .pulse {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--pine);
    box-shadow: 0 0 0 2px var(--pine-soft);
  }
  .call-live {
    background: var(--pine-soft);
    color: var(--pine);
    border-color: transparent;
  }
  .call-live .pulse {
    background: var(--pine);
    box-shadow: 0 0 0 2px var(--pine-soft);
  }
  /* #264 instance convergence badge — warn tone by default, danger for failed.
     Rendered as an <a> to /systemstatus; reset link defaults. */
  .topbar-status.inst {
    background: var(--ember-soft);
    color: var(--ember-ink);
    border-color: transparent;
    text-decoration: none;
    cursor: pointer;
  }
  .topbar-status.inst:hover {
    color: var(--ink);
  }
  .topbar-status.inst.danger {
    background: var(--rust-soft);
    color: var(--rust-ink);
  }
  .icon-btn {
    width: 32px;
    height: 32px;
    border-radius: var(--r-sm);
    display: grid;
    place-items: center;
    cursor: pointer;
    color: var(--ink-2);
    background: transparent;
    border: none;
    position: relative;
    flex-shrink: 0;
    transition: background var(--d-fast) var(--e-out);
  }
  .icon-btn:hover {
    background: var(--surface-2);
    color: var(--ink);
  }
  /* Unread count badge on the notification bell. Anchored top-right like the old
     placeholder dot, but carries the real count (capped 99+). Hidden entirely
     when unread is 0 (the {#if} drops the element). */
  .icon-btn .count {
    position: absolute;
    top: 1px;
    right: 1px;
    min-width: 14px;
    height: 14px;
    padding: 0 3px;
    border-radius: 100px;
    display: grid;
    place-items: center;
    background: var(--ember);
    color: var(--paper);
    font-family: var(--font-mono);
    font-size: 9px;
    font-weight: 600;
    line-height: 1;
    box-shadow: 0 0 0 2px var(--surface);
  }
  /* The bell is now an <a>; reset its link defaults to match the icon buttons. */
  a.icon-btn {
    text-decoration: none;
  }
  .logout {
    display: flex;
    flex-shrink: 0;
  }
  .topbar-chips,
  .topbar-live,
  .topbar-bell,
  .topbar-body-context {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    min-width: 0;
  }
  /* Below 768 px (TASK-208) the search button and the instance badge take
     their icon forms, and the crumbs wrap: those rules are in navShellCss
     (nav-constants.ts) with the breakpoint itself. */
</style>
