<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import Icon from '$lib/components/ui/Icon.svelte'
  import type { PageData } from './$types'
  import { configuredPortalDomain } from './portal-domain'

  let { data }: { data: PageData } = $props()

  // No sample domain: when no portal address is configured the page says so
  // instead of presenting a made-up address as if it were real.
  const domain = $derived(configuredPortalDomain(data.domain))

  // F1-FIX-10-K / K2#2: this page used to offer section toggles, a Haushalt
  // detail level, an Antrag mode and a comments switch, plus a status bar and
  // "DSGVO" lines. None of it was read by gremion-public (config.org.portal_sections
  // has no consumer) and the status/compliance lines were hard-coded claims. A
  // control that does nothing and a fact nobody checked are worse than no control,
  // so they are gone until gremion-public reads real flags and the status comes
  // from a real signal. The stored config key and its API stay untouched.
</script>

<PageTitle title={$t('nav.item.portal')} />

<div class="page-head">
  <div>
    <div class="eyebrow">{$t('portal.portalAdministration')}</div>
    <h1 class="page-title">{$t('dashboard.publicPortal')}</h1>
    {#if domain}
      <div class="page-sub">
        {$t('portal.whatStudentsSeeWithout')} <span class="mono">{domain}</span> {$t('portal.text')}
      </div>
    {/if}
  </div>
  {#if domain}
    <div class="head-actions">
      <a href="https://{domain}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">
        <Icon name="external-link" size={14} /> {$t('settings.appearance.preview')}
      </a>
    </div>
  {/if}
</div>

{#if domain}
  <div class="card card-pad domain-card">
    <div class="eyebrow">{$t('portal.domain')}</div>
    <div class="mono domain-val">{$t('portal.https', { domain })}</div>
  </div>
{:else}
  <div class="card card-pad domain-card" role="note" data-testid="portal-not-set-up">
    <div class="eyebrow">{$t('portal.domain')}</div>
    <h3 class="not-set-up-title">{$t('portal.noPublicPortalSet')}</h3>
    <p class="not-set-up-text">
      {$t('portal.noPublicPortalSet2')}
      <a href="/settings/dienste">{$t('portal.settingsServicesPortal')}</a> {$t('portal.text2')}
    </p>
  </div>
{/if}

<div class="card card-pad not-wired" role="note" data-testid="portal-not-wired">
  <h3>{$t('portal.areasPublicationCannotBe')}</h3>
  <p>
    {$t('portal.whichAreasPublicPortal')}
  </p>
</div>

<style>
  .page-head {
    display: flex; justify-content: space-between; align-items: flex-end;
    margin-bottom: 20px; gap: 20px; flex-wrap: wrap;
  }
  .page-title { font-family: var(--font-display); font-size: 28px; font-weight: 500; letter-spacing: -0.015em; }
  .page-sub { color: var(--ink-muted); font-size: 13.5px; margin-top: 6px; }
  .head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

  .domain-card { margin-bottom: 20px; }
  .domain-val { font-size: 13px; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .not-set-up-title { font-family: var(--font-display); font-size: 15px; font-weight: 600; margin-top: 2px; }
  .not-set-up-text { margin-top: 6px; font-size: 13px; color: var(--ink-muted); max-width: 60ch; }
  .not-set-up-text a { color: var(--accent); text-decoration: underline; }

  .not-wired h3 { font-family: var(--font-display); font-size: 15px; font-weight: 600; }
  .not-wired p { margin-top: 6px; font-size: 13px; color: var(--ink-muted); max-width: 60ch; }
</style>
