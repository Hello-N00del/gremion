<script lang="ts">
  // The section "Struktur" of the form for a new customer: the starting point, the indented list and one group of
  // settings for each committee. It draws what a post came back with (lib/server/structure-form.ts) and holds no state,
  // for the same reason as the page: a value that changed here would be written over what the operator typed.
  // It is a component of its own so that the page holds no checkbox but the modules' (check-pilot-module-defaults.mjs).
  import { Button } from 'bits-ui'
  import type { Issue, structureView } from '$lib/server/structure-form'

  let {
    starts,
    structure,
    issues,
    note,
    disabled,
    priorsUnread = false
  }: {
    starts: readonly { id: string; label: string }[]
    structure: ReturnType<typeof structureView> | null
    issues: readonly Issue[]
    note: string
    disabled: boolean
    /** the earlier creation requests could not be read as the page was drawn */
    priorsUnread?: boolean
  } = $props()

  const rows = $derived(structure?.rows ?? [])
  // the top committee has no choice of its own: it is public
  const publicCount = $derived(rows.filter((r) => r.parentName === null || r.visibility === 'all_members').length)

  // As the script takes over the drawn page it writes the server's state on every radio button and check box, also over
  // one that was clicked before it started. Those are noted here, before that, and put back when the script reaches the list of rows.
  let early: [HTMLInputElement, boolean][] = []
  $effect.pre(() => {
    early = [...document.querySelectorAll<HTMLInputElement>('#struktur ol input')]
      .filter((input) => input.checked !== input.defaultChecked)
      .map((input) => [input, input.checked])
  })

  // The number follows the choices: as the script starts, and at every change. It is written through its element, like
  // the DPIA copy of the page: a value of the template that changed would be written over what the operator typed.
  function count(list: HTMLElement): void {
    const open = list.querySelectorAll('input[type="radio"][value="all_members"]:checked').length
    list.parentElement!.querySelector('[data-public]')!.textContent = String(1 + open)
  }
  const recount = (event: Event): void => count(event.currentTarget as HTMLElement)

  function takeUp(list: HTMLElement): void {
    for (const [input, checked] of early) input.checked = checked
    early = []
    count(list)
  }

  // drawn for a page without the script, where the number is that of the last answer
  function hide(node: HTMLElement): void {
    node.hidden = true
  }
  const startChosen = $derived(structure?.start ?? 'single')
  // an earlier customer that was posted stays in the list even where it is not on offer (their read can fail): a
  // select without the entry would show, and send, the first one instead
  const offered = $derived(
    !startChosen.startsWith('like:') || starts.some((s) => s.id === startChosen)
      ? starts
      : [...starts, { id: startChosen, label: `Wie bei Mandant ${startChosen.slice('like:'.length)}` }]
  )
  const issuesAt = (field: string) => issues.filter((i) => i.field === field)
  // those of the list and the starting point stand right above the button; those of a row are listed with a link to it
  const rowIssues = $derived(issues.filter((i) => i.field !== 'structure-list' && i.field !== 'structure-start'))
  const invalid = (field: string): 'true' | undefined => (issuesAt(field).length ? 'true' : undefined)
  const errorId = (field: string): string | undefined => (issuesAt(field).length ? `err-${field}` : undefined)
</script>

{#snippet fault(field: string)}
  {#if issuesAt(field).length}
    <span id="err-{field}" class="err" role="alert">{#each issuesAt(field) as issue, n (n)}<span class="line">{issue.text}</span>{/each}</span>
  {/if}
{/snippet}

<fieldset id="struktur">
  <legend>Struktur (Gremien und Ämter)</legend>
  <label>
    Ausgangspunkt
    <select id="structure-start" name="start" aria-invalid={invalid('structure-start')} aria-describedby={errorId('structure-start') ?? 'start-hint'}>
      {#each offered as s (s.id)}
        <option value={s.id} selected={startChosen === s.id}>{s.label}</option>
      {/each}
    </select>
  </label>
  {@render fault('structure-start')}
  {#if priorsUnread}
    <p id="priors-unread" class="muted" role="status">Die früheren Anfragen können gerade nicht gelesen werden: die Auswahl „Wie bei Mandant X“ ist darum nicht vollständig (Details im Panel-Log).</p>
  {/if}
  <p id="start-hint" class="muted">Wählen und „Liste übernehmen“ drücken. Eine eigene Liste wird dabei nie ersetzt, nur eine leere oder eine unverändert gebliebene Vorlage.</p>
  <label for="structure-list">Gremien: ein Name je Zeile, Einrückung heißt „darunter“</label>
  <textarea id="structure-list" name="list" rows="10" wrap="off" spellcheck="false" autocomplete="off" aria-invalid={invalid('structure-list')} aria-describedby={errorId('structure-list') ? 'err-structure-list list-hint' : 'list-hint'} value={structure?.list ?? ''}></textarea>
  {@render fault('structure-list')}
  <p id="list-hint" class="muted">Die erste Zeile ist das oberste Gremium. Eingerückt wird mit Leerzeichen oder Tabulatoren; Aufzählungszeichen und Nummern am Zeilenanfang fallen weg. Bitte keine Namen von Personen eintragen. Beim erneuten Übernehmen behält ein Gremium seine Einstellungen, solange Name und Platz gleich bleiben; ein umbenanntes oder verschobenes beginnt mit den Voreinstellungen, auch alle darunter (beim obersten nur es selbst).</p>
  <input type="hidden" name="template" value={structure?.template ?? ''} />
  <input type="hidden" name="taken" value={structure?.taken ?? ''} />
  <!-- the first submit button of the form, so that Enter presses it and never creates a customer -->
  <Button.Root type="submit" class="secondary" name="intent" value="take" formnovalidate formaction="#struktur" aria-describedby="take-hint" {disabled}>Liste übernehmen</Button.Root>
  <p id="take-hint" class="muted">„Zurück“ und Neuladen der Seite leeren das Formular.</p>
  <p class="muted" role="status">{note}</p>
  {#if rowIssues.length}
    <ul class="issues">
      {#each rowIssues as issue, n (n)}
        <li><a href="#{issue.field}">{issue.text}</a></li>
      {/each}
    </ul>
  {/if}

  {#if rows.length}
    <p class="muted">Jedes Gremium unter dem obersten beginnt „Nicht öffentlich“. Füllt „Wie bei Mandant X“ die Liste, bleibt, was dort beim Anlegen gewählt war; eine selbst eingegebene Liste übernimmt davon nichts. Auch von einem nicht öffentlichen Gremium sehen alle angemeldeten Personen den Namen; seine Termine im Kalender sehen nur seine Mitglieder und die Administratoren, außer den Terminen, die eine Wahl einträgt.</p>
    <p class="muted">Ämter: ein Titel je Zeile, keine Namen von Personen. Ämter beginnen ohne Rechte; Rechte werden später in der App vergeben. Ein Zeichen wie „-“, „•“ oder „&amp;“ mit Leerzeichen dahinter am Zeilenanfang gilt als Aufzählungszeichen und fällt weg. Chat-Räume und Dateiordner gibt es nur mit den Modulen Chat und Dateien oben; sie entstehen erst, wenn auf dem Host „gremion-services wire“ für den Mandanten gelaufen ist.</p>
    {#if rows.length > 1}
      <div class="all">
        <Button.Root type="submit" class="secondary" name="intent" value="all-public" formnovalidate formaction="#struktur" {disabled}>Alle Gremien öffentlich machen</Button.Root>
        <Button.Root type="submit" class="secondary" name="intent" value="all-closed" formnovalidate formaction="#struktur" {disabled}>Alle auf nicht öffentlich</Button.Root>
      </div>
    {/if}
    <ol class="units" onchange={recount} use:takeUp>
      {#each rows as r, i (i)}
        <li class="depth-{Math.min(r.depth, 3)}">
          <fieldset class="unit">
            <legend>{r.name || '(ohne Name)'}</legend>
            <p class="muted">{r.parentName === null ? 'Oberstes Gremium, immer öffentlich: es steht für die ganze Organisation und wird mit dem Mandanten für alle sichtbar angelegt.' : `Unter ${r.parentName}`}</p>
            {#if i > 0}
              <label>
                Art
                <select id="u{i}_kind" name="u{i}_kind" aria-invalid={invalid(`u${i}_kind`)} aria-describedby={errorId(`u${i}_kind`)}>
                  {#each r.kinds as k (k.key)}
                    <option value={k.key} selected={r.kind === k.key}>{k.label}</option>
                  {/each}
                </select>
              </label>
              {@render fault(`u${i}_kind`)}
              <fieldset class="choice">
                <legend>Sichtbarkeit</legend>
                <label class="check"><input type="radio" name="u{i}_visibility" value="committee_only" checked={r.visibility === 'committee_only'} aria-describedby="u{i}_closed-line" /> Nicht öffentlich</label>
                <p id="u{i}_closed-line" class="muted under">Nur Mitglieder des Gremiums und Administratoren sehen Protokolle, Beschlüsse und Mitgliederliste.</p>
                <label class="check"><input type="radio" name="u{i}_visibility" value="all_members" checked={r.visibility === 'all_members'} aria-describedby="u{i}_open-line" /> Öffentlich</label>
                <p id="u{i}_open-line" class="muted under">Alle Mitglieder sehen das Gremium und seine Mitgliederliste; sein Name und veröffentlichte Protokolle stehen im öffentlichen Portal.</p>
              </fieldset>
            {/if}
            {#if structure?.chat}
              <label class="check"><input type="checkbox" name="u{i}_room" checked={r.room} /> Chat-Raum</label>
            {:else if r.room}
              <input type="hidden" name="u{i}_room" value="on" />
            {/if}
            {#if structure?.files}
              <label class="check"><input type="checkbox" name="u{i}_folder" checked={r.folder} /> Dateiordner</label>
            {:else if r.folder}
              <input type="hidden" name="u{i}_folder" value="on" />
            {/if}
            <label>
              Gewählte Ämter (ein Titel je Zeile)
              <textarea id="u{i}_elected" name="u{i}_elected" rows="2" autocomplete="off" aria-invalid={invalid(`u${i}_elected`)} aria-describedby={errorId(`u${i}_elected`)} value={r.elected}></textarea>
            </label>
            {@render fault(`u${i}_elected`)}
            <label>
              Bestellte Ämter (ein Titel je Zeile)
              <textarea id="u{i}_appointed" name="u{i}_appointed" rows="2" autocomplete="off" aria-invalid={invalid(`u${i}_appointed`)} aria-describedby={errorId(`u${i}_appointed`)} value={r.appointed}></textarea>
            </label>
            {@render fault(`u${i}_appointed`)}
            <details open={r.advisory || r.kindLabel !== '' || r.childTerm !== '' || issuesAt(`u${i}_childTerm`).length > 0}>
              <summary>Weitere Angaben</summary>
              {#if i > 0}
                <label class="check"><input type="checkbox" name="u{i}_advisory" checked={r.advisory} /> berät nur, beschließt nicht</label>
                <label>
                  Eigene Bezeichnung statt der Art (optional)
                  <input id="u{i}_kindLabel" name="u{i}_kindLabel" autocomplete="off" aria-invalid={invalid(`u${i}_kindLabel`)} aria-describedby={errorId(`u${i}_kindLabel`)} value={r.kindLabel} />
                </label>
                {@render fault(`u${i}_kindLabel`)}
              {/if}
              <label>
                Bezeichnung für die Gremien darunter (optional)
                <input id="u{i}_childTerm" name="u{i}_childTerm" autocomplete="off" aria-invalid={invalid(`u${i}_childTerm`)} aria-describedby={errorId(`u${i}_childTerm`)} value={r.childTerm} />
              </label>
              {@render fault(`u${i}_childTerm`)}
            </details>
          </fieldset>
        </li>
      {/each}
    </ol>
    <p id="public-count" role="status">Öffentliche Gremien: <strong data-public>{publicCount}</strong> von {rows.length}, das oberste mitgezählt.</p>
    <p id="public-count-stale" class="muted" use:hide>Ohne Skript zählt diese Zahl erst nach „Liste übernehmen“ neu.</p>
  {/if}
</fieldset>

<style>
  fieldset,
  label {
    display: grid;
    gap: 0.25rem;
    /* a grid column would otherwise be as wide as the longest line of the list */
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
  }
  fieldset {
    margin: 0;
    gap: 1rem;
    border: 1px solid var(--line);
    padding: 0.75rem 1rem;
  }
  label.check {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }
  /* names are shown in these: one long word must not widen the page */
  legend,
  p,
  .issues {
    overflow-wrap: anywhere;
  }
  p {
    margin: 0;
  }
  input:not([type='checkbox'], [type='radio']),
  select,
  textarea {
    font: inherit;
    padding: 0.4rem 0.5rem;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--fg);
  }
  select {
    max-width: 100%;
  }
  textarea {
    width: 100%;
    box-sizing: border-box;
    resize: vertical;
    tab-size: 4;
  }
  .all {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .units {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.75rem;
  }
  fieldset.unit {
    padding: 0.5rem 0.75rem;
    gap: 0.5rem;
  }
  fieldset.choice {
    gap: 0.25rem;
    border: 0;
    padding: 0;
  }
  .choice legend {
    padding: 0;
  }
  /* the line under a choice starts where its label does */
  .under {
    margin-left: 1.5rem;
    font-size: 0.9rem;
  }
  /* the depth of a committee; no deeper than three steps, so that a narrow screen keeps its width */
  .depth-1 {
    margin-left: 0.75rem;
  }
  .depth-2 {
    margin-left: 1.5rem;
  }
  .depth-3 {
    margin-left: 2.25rem;
  }
  details > label {
    margin-top: 0.5rem;
  }
  .issues {
    margin: 0;
    padding-left: 1.25rem;
  }
  .issues a,
  .err {
    color: var(--bad);
  }
  .err {
    font-size: 0.9rem;
  }
  .line {
    display: block;
    overflow-wrap: anywhere;
  }
  .muted {
    color: var(--muted);
  }
  :global([data-button-root].secondary) {
    background: transparent;
    color: var(--accent);
  }
</style>
