<script lang="ts">
  // Print suite fixture (issue 223): the real AppShell around the kinds of thing a page puts on screen.
  // `data-print="hide"` marks the interface, which must not reach paper; `data-print="keep"` marks
  // content, which must. The attribute is read by the test only; app.css never selects it.
  import AppShell from '../AppShell.svelte'
  import Icon from '$lib/components/ui/Icon.svelte'
  import Pill from '$lib/components/pills/Pill.svelte'
  import { Button } from '$lib/components/ui/button'
  import { Input } from '$lib/components/ui/input'
  import { Select } from '$lib/components/ui/select'
  import type { NavItem } from '../nav-schema'

  let { nav, rows = 120 }: { nav: NavItem[]; rows?: number } = $props()

  const LONG_TEXT =
    'Der Vorstand beschließt, die Mittel für die Einführungswoche freizugeben und die Abrechnung bis zum Ende des Semesters vorzulegen.'
  const COLUMNS = Array.from({ length: 10 }, (_, i) => `Spalte ${i + 1}`)
</script>

{#snippet fixtureBell()}
  <button type="button" aria-label="Benachrichtigungen"><Icon name="bell" size={16} /></button>
{/snippet}
{#snippet fixtureBody()}
  <button type="button">Gremium</button>
{/snippet}

<div data-shell-fixture style="display: contents">
  <AppShell
    {nav}
    activeHref="/members"
    roles={[]}
    userName="Dev Member"
    sourceUrl="https://example.org/source"
    topbarModules={{ bell: fixtureBell }}
    bodyContext={fixtureBody}
  >
    {#snippet children()}
      <h1 data-print="keep">Beschlüsse und Anwesenheit</h1>

      <div role="toolbar" aria-label="Werkzeuge" data-print="hide"><a href="#bold">Fett</a></div>
      <nav aria-label="Abschnitte" data-print="hide"><a href="#section">Abschnitt</a></nav>
      <a class="conv-banner" href="#status" data-print="hide">Die Instanz wird eingerichtet</a>
      <div>
        <button type="button" data-print="hide">Löschen</button>
        <button type="button" data-print="hide"><Icon name="plus" size={13} /> <span>Neu</span></button>
        <button type="button" class="btn" data-print="hide"><span>Speichern</span> <span>jetzt</span></button>
        <Button variant="outline" data-print="hide">Verwalten</Button>
        <Button href="#manage" data-print="hide">Zur Verwaltung</Button>
        <a class="btn" href="#export" data-print="hide">Exportieren</a>
        <input type="search" aria-label="Suche" value="Haushalt" data-print="hide" />
        <input type="text" aria-label="Leeres Feld" placeholder="Name eingeben" data-print="hide" />
        <textarea aria-label="Leere Notiz" placeholder="Anmerkung" data-print="hide"></textarea>
        <!-- Filters and tabs: controls, even with a label and a count. -->
        <button type="button" aria-pressed="true" data-print="hide"><span>Offen</span> <span>3</span></button>
        <div class="segmented" data-print="hide"><button type="button"><span>Aktiv</span> <span>2</span></button></div>
        <aside class="detail-slideover" data-print="hide">Seitenfeld</aside>
      </div>
      <div role="tooltip" data-print="hide">Ein Hinweis</div>
      <div role="menu" data-print="hide"><div role="menuitem" tabindex="-1">Eintrag</div></div>
      <div role="dialog" aria-label="Dialog" data-print="hide">Wirklich löschen?</div>
      <p class="no-print" data-print="hide">Nur am Bildschirm</p>

      <!-- Buttons that are the content of a list: they stay. -->
      <button type="button" data-print="keep"><span>Kim Beispiel</span> <span>kim@example.org</span></button>
      <button type="button" data-print="keep"><Pill tone="success">Alex Muster</Pill></button>
      <button type="button" data-print="keep"><div>Sitzung des Vorstands</div></button>
      <button type="button" class="truncate" data-print="keep">Ganztägiger Termin</button>

      <input type="text" aria-label="Betreff" value="Haushaltsplan" data-print="keep" />
      <!-- The shared fields look like the shared button to a class selector, and carry content. -->
      <Input aria-label="Titel" value="Geschäftsordnung" data-print="keep" />
      <Select aria-label="Status" data-print="keep"><option>Beschlossen</option></Select>
      <textarea aria-label="Wortlaut" data-print="keep" data-testid="long-textarea" rows="2">{Array(12).fill(LONG_TEXT).join('\n')}</textarea>
      <input type="checkbox" class="set-switch" checked aria-label="Aktiv" data-print="keep" />

      <p data-print="keep">
        <Pill tone="warn">Einspruch offen</Pill>
        <span class="text-ink-muted">gedämpfter Text</span>
        <span class="rounded bg-red-50 px-2 text-red-700">abgelehnt</span>
        <a href="#protocol" class="text-accent" data-testid="content-link">Protokoll</a>
      </p>
      <div class="opacity-50" data-print="keep">unbesetzt</div>

      <div class="card boxed" data-testid="scroll-box">
        {#each Array(20) as _, i (i)}<div data-print="keep">Zeile im Kasten {i + 1}</div>{/each}
      </div>

      <div class="card tbl">
        <div class="tbl-row">
          <div>Nr.</div>
          <div>Gegenstand</div>
          <div>Gremium</div>
          <div>Mehrheit</div>
          <div>Einspruch</div>
        </div>
        <div class="tbl-row">
          <div>B-2026-001</div>
          <div class="td-trunc" data-testid="truncated">{LONG_TEXT}</div>
          <div>Vorstand</div>
          <div>5:0:1</div>
          <div>keiner</div>
        </div>
      </div>
      <p class="truncate" data-testid="truncated">{LONG_TEXT} {LONG_TEXT}</p>

      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr>{#each COLUMNS as c (c)}<th class="whitespace-nowrap">{c}</th>{/each}</tr>
          </thead>
          <tbody>
            <tr>
              {#each COLUMNS as c, i (c)}
                <td class="font-mono">{i % 2 ? 'vorname.nachname.mit.sehr.langer.adresse@example.org' : 'Haushaltsausschuss'}</td>
              {/each}
            </tr>
          </tbody>
        </table>
      </div>

      <table class="w-full" data-testid="long-table">
        <thead><tr><th>Nr.</th><th>Beschluss</th></tr></thead>
        <tbody>
          {#each Array(rows) as _, i (i)}
            <tr><td>{i + 1}</td><td data-print="keep">Beschluss {i + 1}</td></tr>
          {/each}
        </tbody>
      </table>
    {/snippet}
  </AppShell>
</div>

<style>
  /* The shapes pages use: a box that scrolls on its own, and a grid table with fixed tracks wider than a sheet. */
  .boxed { max-height: 80px; overflow: auto; flex-shrink: 0; }
  .tbl { overflow: hidden; flex-shrink: 0; }
  .tbl-row { display: grid; grid-template-columns: 130px 1fr 200px 150px 150px; gap: 12px; padding: 11px 16px; }
  .td-trunc { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
