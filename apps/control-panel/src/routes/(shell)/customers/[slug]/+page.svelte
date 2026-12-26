<script lang="ts">
  import { enhance } from '$app/forms'
  import { UNAVAILABLE_LABEL } from '$lib/module-availability'
  import { DISABLE_LOCKED } from '$lib/modules'
  import { originLabel } from '$lib/request-format'
  import { LEDGER_STEP_LABEL as STEP_LABEL } from '$lib/request-state'
  import type { ActionData, PageData } from './$types'

  let { data, form }: { data: PageData; form: ActionData } = $props()

  const STATUS_LABEL: Record<string, string> = { done: 'erledigt', pending: 'ausstehend', failed: 'fehlgeschlagen', open: 'offen', absent: '—' }
  // No script polls: while a request or the setup is active the page reloads itself
  // (meta refresh, allowed by the panel's CSP), and the link reloads on demand.
</script>

<svelte:head>
  <title>{data.slug} · Gremion Betrieb</title>
  {#if data.refresh}<meta http-equiv="refresh" content="5" />{/if}
</svelte:head>

<h1>{data.slug}</h1>

{#if data.latest}
  <section class="request {data.latest.phase}" aria-labelledby="req-h">
    <h2 id="req-h">Anfrage: <span class="phase">{data.latest.label}</span></h2>
    <p role="status">{data.latest.text}</p>
    {#if data.latest.code}<p class="muted">Fehlerkennung: <code>{data.latest.code}</code></p>{/if}
    {#if data.latest.detail}<p class="muted">Begründung (technisch): <code>{data.latest.detail}</code></p>{/if}
    {#if data.latest.active}<p class="muted">Diese Seite lädt sich alle 5 Sekunden neu. <a href="/customers/{data.slug}">Jetzt aktualisieren</a></p>{/if}
    {#if data.latest.retryable}
      <form method="POST" action="?/retry" use:enhance>
        {#if form?.retryError}<p class="error" role="alert">{form.retryError}</p>{/if}
        <button type="submit">Erneut versuchen</button>
      </form>
    {:else if data.latest.retryNote}
      <p class="muted">{data.latest.retryNote}</p>
    {/if}
    {#if data.failureEvents.length}
      <h3>Letzte Meldungen des Ausführers</h3>
      <pre class="events">{#each data.failureEvents as e, i (i)}{e.level === 'error' ? '! ' : '  '}{e.message}
{/each}</pre>
    {/if}
  </section>
{/if}

{#if !data.status}
  {#if !data.latest}<p class="muted" role="status">Noch keine Anfrage und kein Mandant mit diesem Kurznamen.</p>{/if}
{:else}
  <dl>
    <dt>Status</dt><dd>{data.status.status}</dd>
    <dt>Host</dt><dd>{data.status.host ?? '—'}</dd>
    <dt>Kennung</dt><dd><code>{data.status.id}</code></dd>
  </dl>
  {#if data.status.steps === null}
    <p class="muted">Keine Plattform-Datenbank konfiguriert: der Einrichtungsverlauf ist hier nicht lesbar.</p>
  {:else}
    <ol class="steps">
      {#each data.status.steps as s (s.kind)}
        <li class={s.status}>
          <span class="label">{STEP_LABEL[s.kind] ?? s.kind}</span>
          <span class="state">{STATUS_LABEL[s.status]}</span>
        </li>
      {/each}
      {#if data.userManagement}
        <li class={data.userManagement}>
          <span class="label">Neue Benutzerverwaltung (Stand der Einrichtung)</span>
          <span class="state">{STATUS_LABEL[data.userManagement]}</span>
        </li>
      {/if}
    </ol>
  {/if}
{/if}

{#if data.offer.suspend || data.offer.resume}
  <section class="lifecycle" aria-labelledby="life-h">
    <h2 id="life-h">Betrieb</h2>
    {#if form?.lifecycleError}<p class="error" role="alert">{form.lifecycleError}</p>{/if}
    {#if data.offer.suspend}
      <form method="POST" action="?/suspend" use:enhance>
        <p class="muted">Sperren: Anmeldung und Zugriff des Mandanten werden beendet, die Seite zeigt die Sperrmeldung. Die Daten bleiben unangetastet.</p>
        <button type="submit">Mandant sperren</button>
      </form>
    {/if}
    {#if data.offer.resume}
      <form method="POST" action="?/resume" use:enhance>
        <p class="muted">Fortsetzen: Der Mandant wird mit seinen unveränderten Daten wieder freigegeben.</p>
        <button type="submit">Mandant fortsetzen</button>
      </form>
    {/if}
  </section>
{/if}

{#if data.moduleSection}
  <section class="modules" aria-labelledby="mod-h">
    <h2 id="mod-h">Module</h2>
    {#if form?.moduleError}<p class="error" role="alert">{form.moduleError}</p>{/if}
    {#if !data.moduleSection.canAct}
      <p class="muted" role="status">Module können nur für einen aktiven Mandanten ohne laufende Anfrage geändert werden.</p>
    {/if}

    <h3>Aktive Module</h3>
    {#if data.moduleSection.enabled.length === 0}
      <p class="muted">Keine Module aktiv.</p>
    {:else}
      <ul class="mods">
        {#each data.moduleSection.enabled as m (m.id)}
          <li>
            <span>{m.name} <code>{m.id}</code></span>
            {#if data.moduleSection.canAct}
              {#if DISABLE_LOCKED.has(m.id)}
                <p class="muted">Deaktivieren ist bis zum Abgleich der Leaf-Datenbanken gesperrt.</p>
              {:else}
                <form method="POST" action="?/disable_module" use:enhance>
                  <input type="hidden" name="module" value={m.id} />
                  <p class="muted">Deaktivieren: Die Moduldaten werden zuerst exportiert und geprüft, erst danach wird die Moduldatenbank entfernt.</p>
                  <button type="submit">Modul deaktivieren</button>
                </form>
              {/if}
              <details>
                <summary>DPIA-Entscheidung festhalten</summary>
                <form method="POST" action="?/record_dpia" use:enhance>
                  <input type="hidden" name="module" value={m.id} />
                  <label>
                    DPIA für {m.id}
                    <select name="dpia">
                      <option value="" selected>bitte wählen</option>
                      <option value="no">nicht erforderlich</option>
                      <option value="yes">erforderlich</option>
                    </select>
                  </label>
                  <label>
                    Dokumentverweis (Pflicht)
                    <input name="dpiaRef" autocomplete="off" maxlength="500" />
                  </label>
                  <button type="submit">Entscheidung festhalten</button>
                </form>
              </details>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    <h3>Verfügbare Module</h3>
    {#if data.moduleSection.available.length === 0}
      <p class="muted">Keine weiteren Module verfügbar.</p>
    {:else}
      <ul class="mods">
        {#each data.moduleSection.available as m (m.id)}
          <li>
            <span>{m.name} <code>{m.id}</code></span>
            {#if m.denied}
              <p class="unavailable"><strong>{UNAVAILABLE_LABEL}</strong> <span class="muted">{m.denied}</span></p>
              <button type="button" disabled aria-disabled="true">Modul aktivieren</button>
            {:else if data.moduleSection.canAct}
              <form method="POST" action="?/enable_module" use:enhance>
                <input type="hidden" name="module" value={m.id} />
                <label>
                  DPIA für {m.id}
                  <select name="dpia" required>
                    <option value="" selected>bitte wählen</option>
                    <option value="no">nicht erforderlich</option>
                    <option value="yes">erforderlich</option>
                  </select>
                </label>
                <label>
                  Dokumentverweis (Pflicht, auch bei „nicht erforderlich“)
                  <input name="dpiaRef" required autocomplete="off" maxlength="500" />
                </label>
                <button type="submit">Modul aktivieren</button>
              </form>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if data.moduleSection.canAct}
      <h3>Abgleich</h3>
      <p class="muted">Prüft den Anmelde-Realm des Mandanten gegen den Sollzustand (Trockenlauf ändert nichts); „anwenden“ repariert Abweichungen.</p>
      <form method="POST" action="?/reconcile" use:enhance class="inline">
        <input type="hidden" name="apply" value="false" />
        <button type="submit">Abgleich prüfen (Trockenlauf)</button>
      </form>
      <form method="POST" action="?/reconcile" use:enhance class="inline">
        <input type="hidden" name="apply" value="true" />
        <button type="submit">Abgleich anwenden</button>
      </form>
    {/if}

    {#if data.reconcileEvents.length}
      <h3>Ergebnis des letzten Abgleichs</h3>
      <pre class="events">{#each data.reconcileEvents as e, i (i)}{e.level === 'error' ? '! ' : '  '}{e.message}
{/each}</pre>
    {/if}
  </section>
{/if}

{#if data.memberSection}
  {@const ms = data.memberSection}
  <section class="members" aria-labelledby="mem-h">
    <h2 id="mem-h">Vertikale und Mitglieder</h2>
    {#if form?.memberError}<p class="error" role="alert">{form.memberError}</p>{/if}
    {#if form?.memberWarning}
      <p class="warn" role="status">Die Vertikale wurde zum Einspielen angestoßen. {form.memberWarning}</p>
    {:else if ms.wiringWarning}
      <p class="warn" role="status">{ms.wiringWarning}</p>
    {/if}
    {#if ms.unreadable}
      <p class="error" role="alert">Der Stand der Mitgliederlisten ist nicht lesbar (Plattform-Datenbank; Details im Panel-Log). Aktionen werden erst wieder angeboten, wenn er gelesen werden kann.</p>
    {:else if ms.noPlatformDb}
      <p class="error" role="alert">Keine Plattform-Datenbank konfiguriert: es kann keine Anfrage gestellt werden.</p>
    {:else if !ms.canAct}
      <p class="muted" role="status">Vertikale und Mitgliederlisten können nur für einen aktiven Mandanten ohne laufende Anfrage angestoßen werden.</p>
    {:else}
      <h3>Vertikale einspielen</h3>
      {#if ms.structured === true}
        <p class="muted">Für diesen Mandanten liegt eine Anfrage mit eigenen Gremien vor. Eine Vertikale wird deshalb nicht eingespielt, sie würde ihre Beispielgremien dazuschreiben. Gremien und Ämter werden in der App geändert; was von der Anfrage dort fehlt, legt die Gremienverwaltung im Menübereich „Gremien“ mit „Gremium anlegen“ an.</p>
      {:else if ms.structured === null}
        <p class="error" role="alert">Ob der Mandant mit eigenen Gremien angelegt wurde, ist nicht lesbar (Plattform-Datenbank; Details im Panel-Log). Das Einspielen wird erst wieder angeboten, wenn es gelesen werden kann.</p>
      {:else}
        <p class="muted">Spielt die Vorlage der Vertikale (Gremien, Rollen, Einheiten) in den Mandanten ein. Wiederholbar: ein zweiter Lauf ändert nichts.</p>
        <form method="POST" action="?/seedVertical" use:enhance>
          <label>
            Vertikale
            <select name="vertical" required>
              <!-- the list is sorted and seeding cannot be taken back: nothing is chosen for the operator -->
              <option value="" disabled selected>Bitte wählen</option>
              {#each ms.verticals as v (v.id)}<option value={v.id}>{v.label}</option>{/each}
            </select>
          </label>
          <button type="submit">Vertikale einspielen</button>
        </form>
      {/if}

      <h3>Mitgliederliste prüfen</h3>
      <p class="muted">CSV-Datei in UTF-8, höchstens 1 MiB. Die Prüfung schreibt nichts; sie meldet die Nummern abgelehnter Zeilen, nie Namen oder Adressen.</p>
      <p class="muted">
        Spalten (erste Zeile): <code>name,email,body,role</code>. <code>body</code> ist der Name des Gremiums, genau wie beim Anlegen des Mandanten; <code>role</code> ist <code>member</code> oder <code>helper</code> und darf leer bleiben. Aus Excel: „CSV UTF-8 (durch Trennzeichen getrennt)“; Semikolon oder Komma als Trennzeichen sind beide möglich, leere Spalten und Zeilen am Ende werden übergangen.
      </p>
      <form method="POST" action="?/importValidate" enctype="multipart/form-data" use:enhance>
        <label>
          Vertikale
          <select name="vertical" required>
            <!-- the list is sorted and seeding cannot be taken back: nothing is chosen for the operator -->
            <option value="" disabled selected>Bitte wählen</option>
            {#each ms.verticals as v (v.id)}<option value={v.id}>{v.label}</option>{/each}
          </select>
        </label>
        <label>
          Mitgliederliste (CSV)
          <input type="file" name="list" accept=".csv,text/csv" required />
        </label>
        <button type="submit">Liste prüfen</button>
      </form>

      {#if ms.validated}
        {@const v = ms.validated}
        <h3>Geprüfte Liste einspielen</h3>
        <p>Die letzte Prüfung ({v.vertical}) war erfolgreich: die Liste ist formal gültig, keine Zeile wurde abgelehnt. Die Prüfung schreibt nichts und zählt deshalb nichts; wie viele Konten neu angelegt oder verknüpft wurden, steht im Ergebnis des Einspielens.</p>
        <dl class="counts">
          <dt>Prüfsumme (sha256)</dt><dd><code class="sha">{v.sha256}</code></dd>
        </dl>
        <p class="muted">Die Liste wird nach der Prüfung vom Server gelöscht. Zum Einspielen bitte dieselbe Datei erneut wählen; stimmt sie nicht mit der geprüften überein, wird nichts geschrieben. Vor dem Einspielen wird eine Sicherung angelegt, danach ein Wiederholungslauf zur Kontrolle gemacht. Das Einspielen legt Konten an und versendet Einladungen.</p>
        <form method="POST" action="?/importApply" enctype="multipart/form-data" use:enhance>
          <input type="hidden" name="sha256" value={v.sha256} />
          <label>
            Dieselbe Mitgliederliste (CSV)
            <input type="file" name="list" accept=".csv,text/csv" required />
          </label>
          <label class="confirm">
            <input type="checkbox" name="confirm" value="yes" required />
            Die Liste mit dieser Prüfsumme soll jetzt eingespielt werden; dabei werden Konten angelegt und Einladungen versendet.
          </label>
          <button type="submit">Liste einspielen</button>
        </form>
      {/if}
    {/if}

    {#if ms.importEvents.length}
      <h3>Ergebnis der letzten Mitgliederliste</h3>
      <pre class="events">{#each ms.importEvents as e, i (i)}{e.level === 'error' ? '! ' : '  '}{e.message}
{/each}</pre>
    {/if}
  </section>
{/if}

{#if data.requests.length}
  <h2>Anfragen</h2>
  <ul class="requests">
    {#each data.requests as q (q.id)}
      <li>
        <code>{q.kind}</code> · {q.state}
        {#if q.origin === 'host'}<strong class="breakglass">{originLabel(q.origin)}</strong> ({q.hostActor ?? '—'}: {q.reason ?? '—'}){:else if q.origin === 'council'}<strong>{originLabel(q.origin)}</strong>{/if}
        {#if q.outcome}<span class="muted"> — {q.outcome}</span>{/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  h1 {
    font-size: 1.4rem;
    margin: 1.5rem 0 1rem;
  }
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.25rem 1rem;
  }
  dt {
    color: var(--muted);
  }
  .steps {
    padding-left: 1.25rem;
  }
  .steps li {
    display: flex;
    justify-content: space-between;
    max-width: 36rem;
    padding: 0.35rem 0;
    border-bottom: 1px solid var(--line);
  }
  .steps li.done .state {
    color: var(--ok);
  }
  .steps li.failed .state {
    color: var(--bad);
  }
  .steps li.pending .state,
  .steps li.open .state {
    color: var(--warn);
  }
  .request {
    max-width: 36rem;
    border: 1px solid var(--line);
    border-left-width: 4px;
    padding: 0.5rem 1rem;
    margin-bottom: 1.5rem;
  }
  .request h2 {
    font-size: 1.1rem;
  }
  .request.succeeded {
    border-left-color: var(--ok);
  }
  .request.failed,
  .request.refused,
  .request.dead {
    border-left-color: var(--bad);
  }
  .request.queued,
  .request.verifying,
  .request.running,
  .request.expired {
    border-left-color: var(--warn);
  }
  .lifecycle {
    max-width: 36rem;
    margin-bottom: 1.5rem;
  }
  .modules {
    max-width: 36rem;
    margin-bottom: 1.5rem;
  }
  .members {
    max-width: 36rem;
    margin-bottom: 1.5rem;
  }
  .members h3 {
    font-size: 1rem;
    margin: 1rem 0 0.25rem;
  }
  .members label {
    display: block;
    margin: 0.25rem 0;
  }
  .members .confirm {
    margin: 0.5rem 0;
  }
  .counts {
    max-width: 30rem;
  }
  .sha {
    overflow-wrap: anywhere;
  }
  .modules h3 {
    font-size: 1rem;
    margin: 1rem 0 0.25rem;
  }
  .mods {
    list-style: none;
    padding: 0;
  }
  .mods li {
    padding: 0.5rem 0;
    border-bottom: 1px solid var(--line);
  }
  .mods label {
    display: block;
    margin: 0.25rem 0;
  }
  .inline {
    display: inline-block;
    margin-right: 0.5rem;
  }
  .events {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    border: 1px solid var(--line);
    padding: 0.5rem;
  }
  .error {
    color: var(--bad);
  }
  .warn {
    color: var(--warn);
  }
  .muted {
    color: var(--muted);
  }
</style>
