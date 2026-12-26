<script lang="ts">
  import { Button } from 'bits-ui'
  import type { ActionData, PageData } from './$types'
  import { copyDpia } from './dpia-copy'
  import StructureSection from './StructureSection.svelte'

  let { data, form }: { data: PageData; form: ActionData } = $props()

  const disabled = $derived(data.disabled ?? form?.disabled ?? null)
  // a disabled page takes no input, unless it brings typed text back: that must stay usable, to be sent again. Without
  // the module boxes (only the database brings them) a second send would lose the chosen modules, so it stays locked
  const locked = $derived(disabled !== null && (!form?.structure || !data.modules.length))
  const errors = $derived((form?.errors ?? {}) as Record<string, string>)
  const values = $derived((form?.values ?? {}) as Record<string, unknown>)
  // a failed submit keeps the chosen modules (a resubmit must not drop them)
  const checkedModules = $derived(Array.isArray(values.enable) ? (values.enable as unknown[]).map(String) : [])
  const dpiaValues = $derived((values.dpia ?? {}) as Record<string, { requiresDpia?: boolean | null; documentRef?: string }>)
  const key = $derived(String(form?.key || data.key))
  // the further customer hosts of this install (SECONDARY_TENANT_HOSTS); an older page data has none
  const secondaryHosts = $derived((data.secondaryHosts ?? []) as string[])
  // the shared-service modules the install opts in for such customers (SECONDARY_TENANT_MODULES); an older page data has none
  const secondaryModules = $derived((data.secondaryModules ?? []) as string[])
  const secondaryHas = $derived([
    // video comes with chat: the one messages module owns /api/video as well as /api/messages
    ...(secondaryModules.includes('messaging') ? ['Chat', 'Videokonferenz'] : []),
    ...(secondaryModules.includes('files') ? ['Dateien', 'Dokumentbearbeitung'] : []),
    ...(secondaryModules.includes('votes') ? ['Abstimmungen'] : []),
    ...(secondaryModules.includes('content') ? ['Inhalte'] : []),
    ...(secondaryModules.includes('publishing') ? ['Newsletter'] : []),
    ...(secondaryModules.includes('handover') ? ['Übergabe'] : [])
  ])
  const secondaryLacks = $derived([
    ...(secondaryModules.includes('messaging') ? [] : ['Chat']),
    ...(secondaryModules.includes('files') ? [] : ['Dateien', 'Dokumentbearbeitung']),
    ...(secondaryModules.includes('messaging') ? [] : ['Videokonferenz']),
    ...(secondaryModules.includes('votes') ? [] : ['Abstimmungen']),
    ...(secondaryModules.includes('content') ? [] : ['Inhalte']),
    ...(secondaryModules.includes('publishing') ? [] : ['Newsletter']),
    ...(secondaryModules.includes('handover') ? [] : ['Übergabe'])
  ])
  const listDe = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} und ${xs[xs.length - 1]}`)
  // the semester start months: October and April unless a failed submit kept the operator's choice
  const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember']
  const winterMonth = $derived(Number.isInteger(values.termWinterMonth) ? Number(values.termWinterMonth) : 10)
  const summerMonth = $derived(Number.isInteger(values.termSummerMonth) ? Number(values.termSummerMonth) : 4)

  // One DPIA answer for all ticked modules. Its two fields have no name, so they are never submitted.
  //
  // The template of this page must not read anything that changes once the page script runs: Svelte
  // would then write every value={...} of the form again, the value the server rendered over what the
  // operator typed. So there is no $state here; the block is read and written through its elements.
  let answerField: HTMLSelectElement
  let referenceField: HTMLInputElement
  let copyNote: HTMLElement

  // the server markup has the block hidden: without the page script the button could do nothing, and
  // the per-module fields are the whole form
  function reveal(node: HTMLElement): void {
    node.hidden = false
  }

  function copyToModules(): void {
    const owner = answerField.form
    if (!owner) return
    const result = copyDpia(
      owner.querySelectorAll<HTMLInputElement>('input[name="enable"]'),
      (name) => owner.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null,
      answerField.value,
      referenceField.value
    )
    if (!result) copyNote.textContent = 'Bitte zuerst eine Antwort wählen und den Dokumentverweis eintragen.'
    else if (result.filled + result.kept === 0) copyNote.textContent = 'Es ist noch kein Modul angekreuzt.'
    else copyNote.textContent = `Module ausgefüllt: ${result.filled}. Schon mit eigener Angabe und nicht geändert: ${result.kept}.`
  }

  // Enter in the shared reference field copies; it must not send the form
  function copyOnEnter(event: KeyboardEvent): void {
    if (event.key !== 'Enter') return
    event.preventDefault()
    copyToModules()
  }
</script>

<svelte:head><title>Neuer Mandant · Gremion Betrieb</title></svelte:head>

<h1>Neuer Mandant</h1>

{#if disabled}
  <p class="notice warn" role="status">Deaktiviert: {disabled}</p>
{/if}
{#if errors.form}
  <p class="notice warn" role="alert">{errors.form}</p>
{/if}
{#if errors.structure}
  <p class="notice warn" role="alert">{errors.structure} <a href="#struktur">Zum Abschnitt Struktur</a></p>
{/if}

<form method="POST" aria-describedby={disabled ? undefined : 'hint'}>
  <input type="hidden" name="key" value={key} />
  <fieldset disabled={locked}>
    <label>
      Kurzname
      <input name="slug" required autocomplete="off" value={String(values.slug ?? '')} aria-invalid={errors.slug ? 'true' : undefined} />
      {#if errors.slug}<span class="err">{errors.slug}</span>{/if}
    </label>
    <label>
      Kurzname noch einmal eingeben
      <input name="confirmSlug" required autocomplete="off" value={String(values.confirmSlug ?? '')} aria-invalid={errors.confirmSlug ? 'true' : undefined} aria-describedby="slug-once" />
      <span id="slug-once" class="muted">Der Kurzname bleibt dauerhaft (Anmelde-Realm, Datenbank, Kalender) und lässt sich nicht umbenennen.</span>
      {#if errors.confirmSlug}<span class="err">{errors.confirmSlug}</span>{/if}
    </label>
    <label>
      Host
      <input name="host" required autocomplete="off" placeholder="rat.musterstadt.de" value={String(values.host ?? data.expectedHost ?? '')} aria-invalid={errors.host ? 'true' : undefined} aria-describedby={data.expectedHost ? (secondaryHosts.length ? 'host-expected host-secondary' : 'host-expected') : undefined} />
      {#if data.expectedHost && secondaryHosts.length}
        <span id="host-expected" class="muted">Diese Installation ist für den Host <code>{data.expectedHost}</code> eingerichtet.</span>
        <span id="host-secondary" class="muted">Zusätzlich erlaubt: {#each secondaryHosts as h, i}{#if i > 0}{', '}{/if}<code>{h}</code>{/each}; jeder andere Host wird beim Anlegen abgelehnt. {#if secondaryHas.length}Ein Mandant auf einem dieser zusätzlichen Hosts hat die Anmeldung. Er kann Board und Kalender bekommen sowie, für diese Installation freigegeben: {listDe(secondaryHas)}. {#if secondaryLacks.length}Nicht verfügbar sind dort: {listDe(secondaryLacks)}.{/if} Bereits angelegte Mandanten auf diesen Hosts behalten ihre bisherigen Sperren.{:else}Ein Mandant auf einem dieser zusätzlichen Hosts hat keinen Chat, keine Dateien, keine Dokumentbearbeitung und keine Videokonferenz; auch Abstimmungen, Inhalte, Newsletter und Übergabe sind dort nicht verfügbar.{/if}</span>
      {:else if data.expectedHost}<span id="host-expected" class="muted">Diese Installation ist für den Host <code>{data.expectedHost}</code> eingerichtet; jeder andere Host wird beim Anlegen abgelehnt.</span>{/if}
      {#if errors.host}<span class="err">{errors.host}</span>{/if}
    </label>
    <label>
      IT-Administration (E-Mail)
      <input name="itAdmin" type="email" required value={String(values.itAdmin ?? '')} aria-invalid={errors.itAdmin ? 'true' : undefined} />
      {#if errors.itAdmin}<span class="err">{errors.itAdmin}</span>{/if}
    </label>
    <label>
      Gremienverwaltung (E-Mail)
      <input name="councilAdmin" type="email" required value={String(values.councilAdmin ?? '')} aria-invalid={errors.councilAdmin ? 'true' : undefined} />
      {#if errors.councilAdmin}<span class="err">{errors.councilAdmin}</span>{/if}
    </label>
    <label>
      Erstes Gremium (Name, optional)
      <input name="bodyName" autocomplete="off" placeholder="Stadtrat" value={String(values.bodyName ?? '')} aria-invalid={errors.bodyName ? 'true' : undefined} />
      <span class="muted">Mit einer Struktur (unten) ist es die erste Zeile der Liste; dann hier leer lassen.</span>
      {#if errors.bodyName}<span class="err">{errors.bodyName}</span>{/if}
    </label>
    <label>
      Marke: Produktname
      <input name="brandProduct" required autocomplete="off" placeholder="Ratsportal" value={String(values.brandProduct ?? '')} aria-invalid={errors.brandProduct ? 'true' : undefined} />
      {#if errors.brandProduct}<span class="err">{errors.brandProduct}</span>{/if}
    </label>
    <label>
      Marke: Kurzname der Organisation
      <input name="brandOrgShort" required autocomplete="off" placeholder="MS" value={String(values.brandOrgShort ?? '')} aria-invalid={errors.brandOrgShort ? 'true' : undefined} />
      {#if errors.brandOrgShort}<span class="err">{errors.brandOrgShort}</span>{/if}
    </label>
    <label>
      Wintersemester beginnt im
      <select name="termWinterMonth" aria-invalid={errors.termMonths ? 'true' : undefined} aria-describedby={errors.termMonths ? 'err-term' : 'term-hint'}>
        {#each MONTHS as name, i (name)}
          <option value={String(i + 1)} selected={winterMonth === i + 1}>{name}</option>
        {/each}
      </select>
    </label>
    <label>
      Sommersemester beginnt im
      <select name="termSummerMonth" aria-invalid={errors.termMonths ? 'true' : undefined} aria-describedby={errors.termMonths ? 'err-term' : 'term-hint'}>
        {#each MONTHS as name, i (name)}
          <option value={String(i + 1)} selected={summerMonth === i + 1}>{name}</option>
        {/each}
      </select>
      <span id="term-hint" class="muted">Daraus berechnet das Portal die Semesterangabe neben dem Kurznamen (z. B. „WiSe 26/27“ oder „SoSe 27“).</span>
      {#if errors.termMonths}<span id="err-term" class="err">{errors.termMonths}</span>{/if}
    </label>
    <fieldset class="modules">
      <legend>Module (keine sind voreingestellt)</legend>
      <div id="dpia-all" hidden use:reveal>
        <fieldset>
          <legend>Eine Angabe für alle angekreuzten Module</legend>
          <span class="muted">Erst die Module ankreuzen, dann hier einmal ausfüllen und übernehmen. Module mit eigener Angabe bleiben unverändert.</span>
          <label>
            DPIA für alle angekreuzten Module
            <select bind:this={answerField}>
              <option value="" selected>bitte wählen</option>
              <option value="no">nicht erforderlich</option>
              <option value="yes">erforderlich</option>
            </select>
          </label>
          <label>
            Dokumentverweis für alle angekreuzten Module
            <input bind:this={referenceField} onkeydown={copyOnEnter} autocomplete="off" maxlength="500" />
          </label>
          <Button.Root type="button" onclick={copyToModules}>In die angekreuzten Module übernehmen</Button.Root>
          <span class="muted" role="status" bind:this={copyNote}></span>
        </fieldset>
      </div>
      {#each data.modules as m (m.id)}
        <label class="check">
          <input type="checkbox" name="enable" value={m.id} checked={checkedModules.includes(m.id)} disabled={m.denied !== null} />
          {m.name} <code>{m.id}</code>
          {#if m.denied}<span class="muted">gesperrt: {m.denied}</span>{/if}
        </label>
        {#if m.denied === null}
          <div class="dpia">
            <label>
              DPIA für {m.id}
              <select name={`dpia_${m.id}`} aria-invalid={errors.dpia ? 'true' : undefined} aria-describedby={errors.dpia ? 'err-dpia' : undefined}>
                <option value="" selected={typeof dpiaValues[m.id]?.requiresDpia !== 'boolean'}>bitte wählen</option>
                <option value="no" selected={dpiaValues[m.id]?.requiresDpia === false}>nicht erforderlich</option>
                <option value="yes" selected={dpiaValues[m.id]?.requiresDpia === true}>erforderlich</option>
              </select>
            </label>
            <label>
              Dokumentverweis (Pflicht für angekreuzte Module)
              <input name={`dpiaRef_${m.id}`} aria-invalid={errors.dpia ? 'true' : undefined} aria-describedby={errors.dpia ? 'err-dpia' : undefined} autocomplete="off" maxlength="500" value={String(dpiaValues[m.id]?.documentRef ?? '')} />
            </label>
          </div>
        {/if}
      {/each}
      <p class="muted">„vault“ (Tresor) bleibt im Pilotbetrieb abgeschaltet und ist nicht wählbar. Module ohne Isolationsprüfung sind ebenfalls nicht wählbar; die DPIA-Entscheidung trägt weiterhin die Betreiberin oder der Betreiber ein.</p>
      <p id="board-hint" class="muted">Ein angekreuztes „board“ bekommt eine eigene Datenbank und ist nach dem Ausschalten 30 Tage lang wiederherstellbar. Soll der Mandant Aufgaben haben, kreuze „board“ jetzt an. Ohne diesen Haken gibt es auf einer neu eingerichteten Installation keine Aufgaben. Eine ältere Installation kann sie trotzdem zeigen, dann ohne eigene Datenbank und ohne diese Wiederherstellung. Wurde ein Mandant ohne „board“ angelegt, lässt es sich derzeit nicht nachträglich einschalten: die Anfrage dazu wird abgelehnt.</p>
      {#if errors.enable}<span class="err">{errors.enable}</span>{/if}
      {#if errors.dpia}<span id="err-dpia" class="err">{errors.dpia}</span>{/if}
    </fieldset>
    <StructureSection
      starts={data.starts ?? []}
      structure={form?.structure ?? null}
      issues={form?.issues ?? []}
      note={form?.note ?? ''}
      disabled={locked}
      priorsUnread={data.priorsUnread}
    />
    <p id="hint" class="muted">
      Das Panel legt nichts selbst an: es stellt eine Anfrage, die der Ausführer auf dem Host erneut prüft und Schritt für Schritt umsetzt.
    </p>
    <Button.Root type="submit" name="intent" value="create" formaction="/customers/new" disabled={locked}>Mandant anlegen</Button.Root>
  </fieldset>
</form>

<style>
  h1 {
    font-size: 1.4rem;
    margin: 1.5rem 0 1rem;
  }
  form {
    max-width: 36rem;
  }
  fieldset {
    border: 0;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 1rem;
  }
  fieldset.modules {
    border: 1px solid var(--line);
    padding: 0.75rem 1rem;
  }
  label {
    display: grid;
    gap: 0.25rem;
  }
  label.check {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }
  /* without these a fieldset is as wide as its widest content, and the page scrolls sideways on a narrow screen */
  fieldset,
  label {
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
  }
  input:not([type='checkbox']),
  select {
    min-width: 0;
    max-width: 100%;
  }
  input:not([type='checkbox']) {
    font: inherit;
    padding: 0.4rem 0.5rem;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--fg);
  }
  .dpia {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.5rem;
    margin-left: 1.5rem;
  }
  @media (max-width: 40rem) {
    .dpia {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  select {
    font: inherit;
    padding: 0.4rem 0.5rem;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--fg);
  }
  .err {
    color: var(--bad);
    font-size: 0.9rem;
    overflow-wrap: anywhere;
  }
  .muted {
    color: var(--muted);
  }
  .notice.warn {
    border: 1px solid var(--line);
    padding: 0.75rem 1rem;
    color: var(--warn);
  }
  :global([data-button-root]) {
    justify-self: start;
    font: inherit;
    padding: 0.5rem 1rem;
    border: 1px solid var(--accent);
    background: var(--accent);
    color: var(--bg);
    cursor: pointer;
  }
  :global([data-button-root][disabled]) {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
