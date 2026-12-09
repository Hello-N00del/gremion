<script lang="ts">
  import PageTitle from '$lib/components/PageTitle.svelte'
  import { page } from '$app/state'
  import Icon from '$lib/components/ui/Icon.svelte'
  import { resolveBrand } from '$lib/brand'
    import { lang, t } from '$lib/i18n'
  import ModuleOffNotice from '$lib/components/ModuleOffNotice.svelte'
  import { onMount } from 'svelte'
  import { initTheme } from '$lib/stores/theme'
  // Keep the global CSS + self-hosted fonts imported here too: the bundler dedupes them, and the page stays styled if it is
  // ever rendered outside +layout.svelte (an error from the ROOT layout load falls back to the static error template instead).
  // The disabled-module notice does NOT rely on this: hooks.server.ts serves it inside the root layout.
  import '../app.css'
  import '@fontsource/archivo-narrow/400.css'
  import '@fontsource/archivo-narrow/500.css'
  import '@fontsource/archivo-narrow/600.css'
  import '@fontsource/archivo-narrow/700.css'
  import '@fontsource/inter/400.css'
  import '@fontsource/inter/500.css'
  import '@fontsource/inter/600.css'
  import '@fontsource/jetbrains-mono/400.css'
  onMount(initTheme)

  // Tenant brand (v4 re-audit slice 10) — from the layout payload, default-backed.
  const brand = $derived(resolveBrand(page.data.brand))

  // A client-side navigation to a disabled module's page gets a JSON 403 'module-disabled:<id>' from
  // hooks.server.ts (module-off-response.ts); SvelteKit renders this page inside the already-loaded root
  // layout, so the shell is there. A full page load never gets here: it is answered with routes/module-off/[id].
  // Render the honest "Modul nicht aktiv" surface (not a generic 403) naming the module.
  const moduleOff = $derived.by(() => {
    const msg = page.error?.message ?? ''
    if (page.status !== 403 || !msg.startsWith('module-disabled')) return null
    const id = msg.split(':')[1] ?? ''
    return { id }
  })

  // v5 Task 4.4 — 403 role context. The layout payload threads the session
  // (see +layout.server.ts), so the forbidden page can name who is logged in
  // and with which realm role ("Angemeldet als X · Rolle Y"). Highest role wins
  // for the label (the role set is hierarchical). Labels resolve through the
  // i18n store (#187) so the English locale no longer leaks German.
  const ROLE_RANK = ['it-admin', 'council-admin', 'finance', 'member', 'guest']

  const sessionUser = $derived(
    (page.data.session as { user?: { name?: string; roles?: string[] } } | null)?.user ?? null,
  )
  const roleLabel = $derived.by(() => {
    const roles = sessionUser?.roles ?? []
    const top = ROLE_RANK.find((r) => roles.includes(r))
    return top ? $t(`error.role.${top}`) : $t('error.role.guest')
  })
  const isItAdmin = $derived((sessionUser?.roles ?? []).includes('it-admin'))

  // v5 Task 4.4 — 500 reference id (server-generated in handleError).
  const errId = $derived((page.error as App.Error | null)?.errId ?? null)

  // Level 1 (the platform enablement) could not be read: hooks.server.ts answers a module page with 503
  // 'module-state-unavailable' (module-gate.ts). A temporary state: say so with a retry. This text shows where
  // the app shell renders (the load functions, client navigation); a direct document request that the hook
  // refuses gets SvelteKit's own fallback page (there is no src/error.html), which carries the code and no
  // Retry-After. That is the specified behaviour of the page branch.
  const stateUnavailable = $derived(page.status === 503 && page.error?.message === 'module-state-unavailable')

  const detail = $derived.by(() => {
    if (stateUnavailable) return $t('minutes.pleaseReloadPageLater')
    if (page.status === 403) return $t('error.detail.403')
    if (page.status === 404) return $t('error.detail.404')
    if (page.status === 500) return $t('error.detail.500')
    return page.error?.message ?? $t('error.detail.unknown')
  })

  // The detail is a catalogue message for the statuses it knows; for any other the server's own message is shown
  // as it came (German or English, depending on the endpoint), so it is not marked as the person's language.
  const detailIsCatalogue = $derived(
    page.status === 403 || page.status === 404 || page.status === 500 || stateUnavailable || !page.error?.message,
  )

  const heading = $derived(
    moduleOff
      ? $t('common.moduleNotActive')
      : page.status === 404
        ? $t('error.heading.404')
        : $t('error.heading.generic'),
  )

  function reload() {
    if (typeof location !== 'undefined') location.reload()
  }
</script>

<PageTitle title={moduleOff ? $t('common.moduleNotActive') : `${page.status}`} />

{#if moduleOff}
  <ModuleOffNotice moduleId={moduleOff.id} isItAdmin={isItAdmin} />
{:else}
<div class="error-page">
  <!-- WCAG 3.1.2: the page is declared German (<html lang>), the catalogue messages render in the person's locale. -->
  <div class="error-card">
    <div class="error-status" aria-hidden="true">{page.status}</div>
    <div class="eyebrow">{brand.product} · {page.status}</div>
    <h1 class="display error-heading" lang={$lang}>{heading}</h1>

      <p class="error-detail" lang={detailIsCatalogue ? $lang : undefined}>{detail}</p>

      {#if page.status === 403}
        {#if sessionUser}
          <div class="error-context" lang={$lang}>
            {$t('error.context.403.signedInAs')} <strong>{sessionUser.name}</strong> · {$t('error.context.403.role')} <strong>{roleLabel}</strong>.
            {$t('error.context.403.needHigher')}
          </div>
        {:else}
          <div class="error-context" lang={$lang}>
            {$t('error.context.403.anonymous')}
          </div>
        {/if}
      {:else if page.status === 500}
        <div class="error-context" lang={$lang}>
          {$t('error.context.500')}
          {#if errId}
            <div class="error-ref mono">{$t('error.context.500.ref')} <strong>{errId}</strong></div>
          {/if}
        </div>
      {/if}

    <div class="error-actions" lang={$lang}>
      <a href="/" class="btn btn-primary">
        <Icon name="home" size={14} /> {$t('error.action.home')}
      </a>
      {#if page.status === 500 || stateUnavailable}
        <button type="button" class="btn" onclick={reload}>
          <Icon name="refresh" size={14} /> {$t('error.action.retry')}
        </button>
      {/if}
    </div>
  </div>
</div>
{/if}

<style>
  .error-page {
    display: flex;
    justify-content: center;
    padding: 80px 20px;
  }
  .error-card {
    width: 100%;
    max-width: 460px;
    text-align: center;
  }
  .error-status {
    font-family: var(--font-display);
    font-size: 84px;
    font-weight: 600;
    line-height: 1;
    letter-spacing: -0.04em;
    color: var(--ink-faint);
  }
  .eyebrow {
    margin-top: 14px;
  }
  .error-heading {
    font-size: 22px;
    font-weight: 600;
    letter-spacing: -0.02em;
    margin-top: 4px;
  }
  .error-detail {
    color: var(--ink-muted);
    font-size: 14px;
    margin-top: 8px;
  }
  .error-context {
    margin: 16px auto 0;
    max-width: 380px;
    padding: 10px 14px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    font-size: 12.5px;
    color: var(--ink-2);
  }
  .error-ref {
    margin-top: 8px;
    font-size: 12px;
    letter-spacing: 0.04em;
    color: var(--ink-muted);
  }
  .error-ref strong {
    color: var(--ink);
  }
  .error-actions {
    display: flex;
    gap: 10px;
    justify-content: center;
    margin-top: 22px;
  }
</style>
