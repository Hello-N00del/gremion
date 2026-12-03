<script lang="ts">
  import type { PageData, LayoutData } from './$types'
  import Icon from '$lib/components/ui/Icon.svelte'
  import { lang, t } from '$lib/i18n'
  import { scopeLabels, type ScopeKind } from '$lib/auth/labels'
  import { goto } from '$app/navigation'
  import { untrack } from 'svelte'
  import { renderSafeMarkdown } from '$lib/safe-markdown'

  // Tab bodies lifted in as section panels (logic unchanged):
  // Keep TabModules first: imported after the other tabs, the vitest SSR render of this file loses its
  // virtual style module (CssSyntaxError on the script text) on this toolchain.
  import TabModules from './tabs/TabModules.svelte'
  import TabGeneral from './tabs/TabGeneral.svelte'
  import TabServices from './tabs/TabServices.svelte'
  import TabEmail from './tabs/TabEmail.svelte'
  import TabLegal from './tabs/TabLegal.svelte'
  import TabRetention from './tabs/TabRetention.svelte'
  import TabBackups from './tabs/TabBackups.svelte'
  import TabAccessibility from './tabs/TabAccessibility.svelte'
  import TabDangerZone from './tabs/TabDangerZone.svelte'
  import ProfileSection from './ProfileSection.svelte'
  // Datenschutz inline form (lifted from compliance/+page.svelte)
  import { Button } from '$lib/components/ui/button'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'

  let {
    data,
    activeSection,
  }: { data: PageData & LayoutData; activeSection?: string } = $props()

  type SectionKey =
    | 'profil'
    | 'darstellung'
    | 'organisation'
    | 'module'
    | 'dienste'
    | 'email'
    | 'rechtliches'
    | 'datenschutz'
    | 'sicherungen'
    | 'loeschfristen'
    | 'gefahrenzone'

  type Section = {
    key: SectionKey
    label: string
    icon: string
    group: string
    show: boolean
    danger?: boolean
  }

  const sections: Section[] = $derived([
    { key: 'profil', label: $t('settings.section.profil'), icon: 'badge', group: $t('settings.group.account'), show: true },
    { key: 'darstellung', label: $t('settings.section.darstellung'), icon: 'eye', group: $t('settings.group.account'), show: true },
    { key: 'organisation', label: $t('settings.section.organisation'), icon: 'settings', group: $t('settings.group.admin'), show: data.isITAdmin },
    // Karenz phase 1: council-admin (isAdmin; an it-admin is one too) switches feature modules on.
    { key: 'module', label: $t('settings.section.module'), icon: 'settings', group: $t('settings.group.admin'), show: data.isAdmin },
    { key: 'dienste', label: $t('settings.section.dienste'), icon: 'settings', group: $t('settings.group.admin'), show: data.isITAdmin },
    { key: 'email', label: $t('settings.section.email'), icon: 'send', group: $t('settings.group.admin'), show: data.isITAdmin },
    { key: 'rechtliches', label: $t('settings.section.rechtliches'), icon: 'file', group: $t('settings.group.admin'), show: data.isITAdmin },
    { key: 'datenschutz', label: $t('settings.section.datenschutz'), icon: 'shield', group: $t('settings.group.admin'), show: data.isITAdmin },
    { key: 'sicherungen', label: $t('settings.section.sicherungen'), icon: 'folder', group: $t('settings.group.system'), show: data.isITAdmin },
    { key: 'loeschfristen', label: $t('settings.section.loeschfristen'), icon: 'clock', group: $t('settings.group.system'), show: data.isITAdmin },
    { key: 'gefahrenzone', label: $t('settings.section.gefahrenzone'), icon: 'lock', group: $t('settings.group.system'), show: data.isITAdmin, danger: true },
  ])
  const visible = $derived(sections.filter((s) => s.show))

  // Active section: alias route passes activeSection; else default 'profil'.
  // Guard against a member landing on an admin-only deep-link (they silently
  // fall back to Profil, matching the prototype's show-based filtering).
  // TASK-062: a (writable) $derived, not $state + $effect, so the deep-linked
  // section is already chosen during SSR. An $effect never runs on the server,
  // so /settings/darstellung used to render Profil until hydration, and the
  // language switch (a JS-off form) was unreachable without JavaScript.
  // selectSection() still reassigns it on click.
  let activeKey = $derived.by<SectionKey>(() => {
    const want = (activeSection ?? 'profil') as SectionKey
    return visible.some((s) => s.key === want) ? want : 'profil'
  })
  const cur = $derived(visible.find((s) => s.key === activeKey) ?? visible[0])

  // Group the nav by Konto / Verwaltung / System (insertion order preserved).
  const groups = $derived.by(() => {
    const out: { name: string; items: Section[] }[] = []
    for (const s of visible) {
      let g = out.find((x) => x.name === s.group)
      if (!g) {
        g = { name: s.group, items: [] }
        out.push(g)
      }
      g.items.push(s)
    }
    return out
  })

  const SUBTITLE: Record<SectionKey, string> = $derived({
    profil: $t('settings.subtitle.profil'),
    darstellung: $t('settings.subtitle.darstellung'),
    organisation: $t('settings.subtitle.organisation'),
    module: $t('settings.subtitle.module'),
    dienste: $t('settings.subtitle.dienste'),
    email: $t('settings.subtitle.email'),
    rechtliches: $t('settings.subtitle.rechtliches'),
    datenschutz: $t('settings.subtitle.datenschutz'),
    sicherungen: $t('settings.subtitle.sicherungen'),
    loeschfristen: $t('settings.subtitle.loeschfristen'),
    gefahrenzone: $t('settings.subtitle.gefahrenzone'),
  })

  function selectSection(k: SectionKey) {
    activeKey = k
    // Keep the deep-link URL in sync (shareable) without a hard nav.
    goto(`/settings/${k}`, { replaceState: true, noScroll: true, keepFocus: true })
  }

  // ---- profile card (unchanged from the old landing page) ----
  // ScopeKind lost its 'finance' member with the kernel carve — finance group
  // labels belong to the finance feature module, not to $lib/auth.
  function chipClass(kind: ScopeKind): '' | 'admin' {
    return kind === 'admin' ? 'admin' : ''
  }
  // The name just saved in Settings > Profil (read from Keycloak) wins over the session's name, which
  // only changes at the next sign-in.
  const shownName = $derived(
    [data.profile?.firstName, data.profile?.lastName].filter(Boolean).join(' ') || (data.user?.name ?? ''),
  )
  const initials = $derived(
    shownName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join('') || '?',
  )
  const scopes = $derived(scopeLabels(data.user?.groups ?? []))

  // compliance form state (lifted from compliance/+page.svelte) — datenschutz
  // panel. These are an intentional one-time snapshot of the loaded config: the
  // admin edits the fields locally and saves. `untrack` makes the deliberate,
  // non-reactive seed explicit so Svelte doesn't warn about a captured prop.
  let compVals = $state({ ...untrack(() => data.config?.compliance ?? {}) })
  let compDoc = $state(untrack(() => data.loeschkonzept ?? ''))
  let compSaving = $state(false)
  let compSaved = $state(false)
  let compErr = $state('')
  // TRD-162: record of processing activities. `vvtOverrides` is the per-module
  // admin override map (a one-time snapshot like compVals); inputs show the
  // effective value and writing one creates/updates that module's override.
  type VvtActivity = {
    moduleId: string
    activity: string
    purpose: string
    dataCategories: string[]
    retention: string
    overridden: boolean
  }
  type VvtOverride = { purpose?: string; data_categories?: string[]; retention?: string }
  let vvtActivities = $state<VvtActivity[]>(untrack(() => (data.verarbeitungsverzeichnis?.activities ?? []) as VvtActivity[]))
  let vvtDoc = $state(untrack(() => data.verarbeitungsverzeichnis?.document ?? ''))
  let vvtOverrides = $state<Record<string, VvtOverride>>({
    ...untrack(() => (data.config?.compliance?.processing_overrides ?? {}) as Record<string, VvtOverride>),
  })
  let vvtSaving = $state(false)
  let vvtSaved = $state(false)
  let vvtErr = $state('')
  function vvtSet(id: string, patch: VvtOverride) {
    vvtOverrides[id] = { ...vvtOverrides[id], ...patch }
  }
  async function saveVvt() {
    vvtSaving = true
    vvtSaved = false
    vvtErr = ''
    try {
      const res = await fetch('/api/settings/verarbeitungsverzeichnis', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ overrides: vvtOverrides }),
      })
      const body = await res.json()
      if (!res.ok) vvtErr = body.error ?? 'Fehler beim Speichern'
      else {
        vvtDoc = body.data.document
        vvtActivities = body.data.activities
        vvtSaved = true
      }
    } finally {
      vvtSaving = false
    }
  }

  async function saveCompliance() {
    compSaving = true
    compSaved = false
    compErr = ''
    try {
      const res = await fetch('/api/settings/loeschkonzept', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(compVals),
      })
      const body = await res.json()
      if (!res.ok) compErr = body.error ?? 'Fehler beim Speichern'
      else {
        compDoc = body.data.document
        compSaved = true
      }
    } finally {
      compSaving = false
    }
  }
</script>

<!--
  WCAG 3.1.2: this page is declared German (<html lang>, content-locale.ts) while the catalogue strings
  render in the person's locale, so every region made of them says so. Hard-coded German stays unmarked.
-->
<div class="settings-wrap">
  <div class="page-head">
    <div lang={$lang}>
      <div class="eyebrow">{$t('settings.title')}</div>
      <h1 class="page-title">{$t('settings.title')}</h1>
      <div class="page-sub">
        {data.isITAdmin ? $t('settings.page.sub.admin') : $t('settings.page.sub.member')}
      </div>
    </div>
  </div>

  <div class="set-layout">
    <nav class="set-nav" lang={$lang} aria-label={$t('settings.nav.aria')}>
      {#each groups as g (g.name)}
        <div class="set-nav-group">{g.name}</div>
        {#each g.items as s (s.key)}
          <button
            type="button"
            class="set-nav-item {s.danger ? 'danger' : ''} {activeKey === s.key ? 'on' : ''}"
            aria-current={activeKey === s.key ? 'page' : undefined}
            onclick={() => selectSection(s.key)}
          >
            <span class="ic"><Icon name={s.icon} size={16} /></span>
            <span>{s.label}</span>
          </button>
        {/each}
      {/each}
      {#if data.isITAdmin}
        <div class="set-nav-note">
          <b>{$t('nav.item.members')}</b>, <b>{$t('nav.section.committees')}</b>
          {$t('settings.nav.note.and')} <b>{$t('nav.item.votes')}</b>
          {$t('settings.nav.note.tail')}
        </div>
      {/if}
    </nav>

    <div class="set-panel">
      <div class="set-panel-head" lang={$lang}>
        <h2>{cur.label}</h2>
        <p>{SUBTITLE[cur.key]}</p>
      </div>

      {#if activeKey === 'profil'}
        <!-- Profile card (the Konto › Profil content) -->
        <div class="card card-pad user-card">
          <div class="user-avatar">{initials}</div>
          <div class="user-body">
            <div class="display user-name">{shownName || '—'}</div>
            <div class="mono user-email">{data.profile?.email || data.user?.email || '—'}</div>
            <div class="user-chips">
              {#each scopes as s (s.label)}
                <span class="scope-chip {chipClass(s.kind)}">{s.label}</span>
              {/each}
              {#if data.stepUpEnforced && data.mfaEnrolled === true}
                <span class="pill pill-success" lang={$lang}><Icon name="shield" size={11} /> {$t('settings.profile.mfaOn')}</span>
              {:else if data.stepUpEnforced && data.mfaEnrolled === false}
                <span class="pill" lang={$lang}><Icon name="shield" size={11} /> {$t('settings.profile.mfaOff')}</span>
              {/if}
            </div>
          </div>
        </div>
        <ProfileSection
          profile={data.profile}
          emailActionAvailable={data.emailActionAvailable}
          accountActionResult={data.accountActionResult}
        />
        <div class="profil-note" lang={$lang}>
          {$t('settings.profileNote.head')}
          <b>{$t('settings.section.darstellung')}</b>.
        </div>
      {:else if activeKey === 'darstellung'}
        <TabAccessibility />
      {:else if activeKey === 'organisation' && data.config}
        <TabGeneral org={data.config.org} fallbackName={data.config.brand?.org_short ?? ''} termMonths={data.config.brand?.term_months ?? null} />
      {:else if activeKey === 'module' && data.isAdmin}
        <TabModules />
      {:else if activeKey === 'dienste' && data.config}
        <TabServices org={data.config.org} />
      {:else if activeKey === 'email' && data.config}
        <TabEmail smtp={data.config.smtp} />
      {:else if activeKey === 'rechtliches' && data.config}
        <TabLegal legal={data.config.legal} />
      {:else if activeKey === 'datenschutz' && data.config}
        <!-- compliance form + Löschkonzept preview (lifted from compliance/+page.svelte) -->
        <div class="space-y-5">
          <p class="text-sm text-ink-muted">
            Diese Felder fließen in das automatisch generierte Löschkonzept ein. Alle Werte sind
            optional — fehlende Werte werden im Dokument gekennzeichnet.
          </p>
          {#if data.isAdmin}
            <p class="text-sm">
              <a href="/settings/zugriffsprotokoll" class="underline" data-testid="link-zugriffsprotokoll">Zugriffsprotokoll des Betreibers ansehen</a>
              — wer, wann und warum auf die Daten deines Gremiums zugegriffen hat.
            </p>
          {/if}
          <div class="grid gap-4 sm:grid-cols-2">
            <div class="space-y-1">
              <Label for="controller_name">Verantwortliche Stelle</Label>
              <Input id="controller_name" bind:value={compVals.controller_name} placeholder="Mustergremium" />
            </div>
            <div class="space-y-1">
              <Label for="controller_address">Anschrift</Label>
              <Input id="controller_address" bind:value={compVals.controller_address} placeholder="Musterstraße 1, 12345 Musterstadt" />
            </div>
            <div class="space-y-1">
              <Label for="dpo_name">Datenschutzbeauftragte(r)</Label>
              <Input id="dpo_name" bind:value={compVals.dpo_name} placeholder="Max Muster" />
            </div>
            <div class="space-y-1">
              <Label for="dpo_email">E-Mail DSB</Label>
              <Input id="dpo_email" type="email" bind:value={compVals.dpo_email} placeholder="dpo@example.org" />
            </div>
          </div>
          <div class="space-y-1">
            <Label for="purpose_description">Zweck der Verarbeitung</Label>
            <textarea
              id="purpose_description"
              bind:value={compVals.purpose_description}
              rows={3}
              class="w-full rounded-md border bg-paper px-3 py-2 text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
              placeholder="Betrieb einer selbst gehosteten Plattform für studentische Verwaltung."
            ></textarea>
          </div>
          {#if compErr}<p class="text-sm text-rust">{compErr}</p>{/if}
          {#if compSaved}<p class="text-sm text-green-600">Gespeichert und Löschkonzept aktualisiert.</p>{/if}
          <div class="flex items-center gap-3">
            <Button onclick={saveCompliance} disabled={compSaving}>
              {compSaving ? 'Speichern…' : 'Speichern'}
            </Button>
            <a href="/settings/compliance/print" target="_blank" rel="noopener" class="text-sm text-accent hover:underline">
              Löschkonzept drucken →
            </a>
          </div>
          <div>
            <h3 class="text-sm font-semibold mb-3 text-ink-muted uppercase tracking-wide">Vorschau Löschkonzept</h3>
            <!-- eslint-disable-next-line svelte/no-at-html-tags — renderSafeMarkdown escapes the whole source; its output holds only the tags it writes -->
            <div class="text-sm leading-relaxed text-ink/80 overflow-auto max-h-96" data-testid="loeschkonzept-preview">{@html renderSafeMarkdown(compDoc, { baseHeading: 4 })}</div>
          </div>
        </div>
        {#if data.verarbeitungsverzeichnis}
          <div class="space-y-4 mt-8">
            <h3 class="text-sm font-semibold text-ink-muted uppercase tracking-wide">Verzeichnis von Verarbeitungstätigkeiten</h3>
            <p class="text-sm text-ink-muted">
              Vorbefüllt aus den aktivierten Modulen und bei jeder Änderung der Modulauswahl neu erzeugt. Eigene
              Anpassungen bleiben erhalten.
            </p>
            {#each vvtActivities as a (a.moduleId)}
              <div class="space-y-2 rounded-md border p-3">
                <div class="text-sm font-medium">{a.activity}{a.overridden ? ' (angepasst)' : ''}</div>
                <Label for={`vvt-purpose-${a.moduleId}`}>Zweck</Label>
                <Input
                  id={`vvt-purpose-${a.moduleId}`}
                  value={vvtOverrides[a.moduleId]?.purpose ?? a.purpose}
                  oninput={(e) => vvtSet(a.moduleId, { purpose: e.currentTarget.value })}
                />
                <Label for={`vvt-cats-${a.moduleId}`}>Datenkategorien (eine pro Zeile)</Label>
                <textarea
                  id={`vvt-cats-${a.moduleId}`}
                  rows={3}
                  class="w-full rounded-md border bg-paper px-3 py-2 text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                  value={(vvtOverrides[a.moduleId]?.data_categories ?? a.dataCategories).join('\n')}
                  oninput={(e) =>
                    vvtSet(a.moduleId, {
                      data_categories: e.currentTarget.value.split('\n').map((x) => x.trim()).filter(Boolean),
                    })}
                ></textarea>
                <Label for={`vvt-ret-${a.moduleId}`}>Löschfrist</Label>
                <Input
                  id={`vvt-ret-${a.moduleId}`}
                  value={vvtOverrides[a.moduleId]?.retention ?? a.retention}
                  oninput={(e) => vvtSet(a.moduleId, { retention: e.currentTarget.value })}
                />
                {#if vvtOverrides[a.moduleId]}
                  <button
                    type="button"
                    class="text-xs text-accent hover:underline"
                    onclick={() => {
                      const { [a.moduleId]: _drop, ...rest } = vvtOverrides
                      vvtOverrides = rest
                    }}
                  >
                    Auf Vorgabe zurücksetzen
                  </button>
                {/if}
              </div>
            {/each}
            {#if vvtErr}<p class="text-sm text-rust">{vvtErr}</p>{/if}
            {#if vvtSaved}<p class="text-sm text-green-600">Gespeichert und Verzeichnis aktualisiert.</p>{/if}
            <div class="flex items-center gap-3">
              <Button onclick={saveVvt} disabled={vvtSaving}>{vvtSaving ? 'Speichern…' : 'Verzeichnis speichern'}</Button>
              <a href="/settings/compliance/verzeichnis-print" target="_blank" rel="noopener" class="text-sm text-accent hover:underline">
                Verzeichnis drucken →
              </a>
            </div>
            <!-- eslint-disable-next-line svelte/no-at-html-tags — renderSafeMarkdown escapes the whole source; its output holds only the tags it writes -->
            <div class="text-sm leading-relaxed text-ink/80 overflow-auto max-h-96" data-testid="vvt-preview">{@html renderSafeMarkdown(vvtDoc, { baseHeading: 4 })}</div>
          </div>
        {/if}
      {:else if activeKey === 'sicherungen' && data.config}
        <TabBackups backups={data.config.backups} />
      {:else if activeKey === 'loeschfristen' && data.config}
        <TabRetention />
      {:else if activeKey === 'gefahrenzone' && data.isITAdmin}
        <TabDangerZone />
      {/if}
    </div>
  </div>
</div>

<style>
  /* Profile-card + page-head rules carried over from the old landing page.
     Generic primitives (.card, .card-pad, .pill, .btn, .eyebrow, .mono,
     .display) come from app.css; the .set-* section layout lives in app.css
     so .dark auto-switches. */

  .settings-wrap {
    max-width: 1040px;
    margin: 0 auto;
  }

  .page-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    margin-bottom: 22px;
    gap: 20px;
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

  .user-card {
    display: flex;
    align-items: center;
    gap: 24px;
    flex-wrap: wrap;
  }
  .user-avatar {
    width: 76px;
    height: 76px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--accent-soft);
    color: var(--accent-ink);
    display: grid;
    place-items: center;
    font-family: var(--font-display);
    font-size: 26px;
    font-weight: 600;
  }
  .user-body {
    flex: 1;
    min-width: 220px;
  }
  .user-name {
    font-size: 20px;
    font-weight: 600;
  }
  .user-email {
    font-size: 12px;
    color: var(--ink-muted);
    margin-top: 2px;
  }
  .user-chips {
    display: flex;
    gap: 6px;
    margin-top: 10px;
    flex-wrap: wrap;
    align-items: center;
  }

  .scope-chip {
    font-family: var(--font-mono);
    font-size: 9.5px;
    background: var(--surface-2);
    color: var(--ink-2);
    border: 1px solid var(--border);
    padding: 2px 7px;
    border-radius: 3px;
    letter-spacing: 0.04em;
    white-space: nowrap;
  }
  .scope-chip.admin {
    background: var(--rust-soft);
    color: var(--rust-ink);
    border-color: transparent;
  }

  .profil-note {
    font-size: 11.5px;
    color: var(--ink-muted);
    margin-top: 12px;
  }
  .profil-note b {
    color: var(--ink-2);
  }
</style>
