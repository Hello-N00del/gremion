<script lang="ts">
  import { untrack } from 'svelte'
  import { invalidateAll } from '$app/navigation'
  import { Button } from '$lib/components/ui/button'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'
  import KarenzStatus from '$lib/components/KarenzStatus.svelte'
  import ModuleOffWarning from '$lib/components/ModuleOffWarning.svelte'
  import ModuleSwitchNotice from '$lib/components/ModuleSwitchNotice.svelte'
  import OperatorModuleList from './OperatorModuleList.svelte'
  import UnavailableModuleList from './UnavailableModuleList.svelte'
  import { lang, t } from '$lib/i18n'
  import { fillText } from '$lib/modules/fill-text'
  import type { KarenzView, ModuleDeletionPreview, ModuleOverview, ModuleOverviewItem } from '$lib/modules/switch-preview'

  // The council admin's module switches. A switch is a request to the platform (POST /api/settings/modules)
  // that the host carries out; this page only reports what the server says and polls while a request is
  // pending. Nothing here reads as "switched" before the request is applied. Switching OFF opens the red
  // warning (what is deleted after 30 days, what is kept) and then the typed-name gate. A module that is
  // off keeps its 30 days (Karenz): the status block shows the days left, the problems, the sealed copies
  // and the one button that restores the module, which is the same enable request as any other.
  //
  // A switch needs a fresh second factor. Without one the server keeps the confirmed input and answers 401,
  // and the browser leaves for /auth/step-up. This page then holds nothing any more, so it leaves a mark in
  // the tab (no content, only "a switch is waiting") and, when it is back, asks the server once to carry the
  // kept switch out ({ resume: true }). The server decides everything; a resume it refuses is shown here and
  // never leads to a second round trip.
  let {
    pollMs = 5000,
    navigate = (url: string) => {
      window.location.assign(url)
    },
  }: { pollMs?: number; navigate?: (url: string) => void } = $props()

  const API = '/api/settings/modules'
  const STEP_UP = '/auth/step-up?returnTo=/settings/module'
  const RESUME_MARK = 'gremion.module-switch.resume'
  const REOPEN_MARK = 'gremion.module-switch.reopen'
  const RESUME_MARK_MAX_AGE_MS = 15 * 60_000

  type Load = 'loading' | 'ready' | 'notConfigured' | 'error'
  let load = $state<Load>('loading')
  let overview = $state<ModuleOverview | null>(null)

  // The enable form with the DPIA fields (one module at a time).
  let dpiaFor = $state<string | null>(null)
  let dpiaAnswer = $state('')
  let dpiaRef = $state('')
  // A submit or preview in flight, and the last refusal text per module.
  let busyId = $state<string | null>(null)
  let errors = $state<Record<string, string>>({})
  // The switch-off warning.
  let warning = $state<{ preview: ModuleDeletionPreview; busy: boolean; error: string | null } | null>(null)

  // The last refresh failed after a good one: the list on screen may be out of date.
  let stale = $state(false)
  // A switch kept for the second factor was not carried out, and the answer names no module.
  let resumeError = $state<string | null>(null)

  const pending = $derived(overview?.modules.some((m) => m.pending.length > 0) ?? false)

  function refreshFailed(why: unknown): void {
    if (overview === null) load = 'error'
    else stale = true
    console.warn('[settings/modules] refresh failed:', why)
  }

  /** Did any module's on/off state change between two lists? The server reports the state the gate has (a pending request keeps the old one). */
  function stateChanged(before: ModuleOverview, after: ModuleOverview): boolean {
    const was = new Map(before.modules.map((m) => [m.moduleId, m.enabled]))
    return after.modules.some((m) => was.has(m.moduleId) && was.get(m.moduleId) !== m.enabled)
  }

  /**
   * The navigation comes from the root layout load (config.modules), which does not run again while this page stays
   * open: ask for it, or the entry of a module that was just switched off stays in the rail (and one that was
   * switched on does not appear). A failed reload is only logged: the list on this page is right either way.
   */
  async function reloadShell(): Promise<void> {
    try {
      await invalidateAll()
    } catch (err) {
      console.warn('[settings/modules] the navigation could not be reloaded:', err instanceof Error ? err.message : err)
    }
  }

  async function refresh(): Promise<void> {
    try {
      const res = await fetch(API)
      const body = await res.json().catch(() => null)
      if (res.status === 503 && body?.code === 'NOT_CONFIGURED') {
        load = 'notConfigured'
        return
      }
      if (!res.ok || !body?.success) {
        // A poll that fails keeps the last good list (flagged as possibly out of date); only the first
        // load turns into an error.
        refreshFailed(res.status)
        return
      }
      const next = body.data as ModuleOverview
      const switched = overview !== null && stateChanged(overview, next)
      overview = next
      load = 'ready'
      stale = false
      if (switched) void reloadShell()
    } catch (err) {
      refreshFailed(err instanceof Error ? err.message : err)
    }
  }

  /**
   * Leave for the second factor. Two kinds of mark, both without content:
   *  - no module: a confirmed switch is waiting on the server; once back, this page asks for it to be carried out;
   *  - a module id (the preview asked for the second factor BEFORE the warning opened): nothing was confirmed yet,
   *    the mark only says whose warning to open again, so the admin confirms once, after the round trip.
   */
  function toStepUp(reopenFor?: string): void {
    try {
      if (reopenFor === undefined) sessionStorage.setItem(RESUME_MARK, Date.now().toString())
      else sessionStorage.setItem(REOPEN_MARK, `${Date.now()}:${reopenFor}`)
    } catch {
      // no tab storage: the action is repeated by hand after the second factor
    }
    navigate(STEP_UP)
  }

  /** The module whose warning to open again after the second factor, once; a stale or malformed mark is dropped. */
  function takeReopenMark(): string | null {
    try {
      const left = sessionStorage.getItem(REOPEN_MARK)
      if (left === null) return null
      sessionStorage.removeItem(REOPEN_MARK)
      const at = left.indexOf(':')
      if (at < 1) return null
      const age = Date.now() - Number(left.slice(0, at))
      return Number.isFinite(age) && age >= 0 && age <= RESUME_MARK_MAX_AGE_MS ? left.slice(at + 1) : null
    } catch {
      return null
    }
  }

  /**
   * True once per round trip: the mark is removed as it is read, so a reload never resumes again. A mark
   * older than RESUME_MARK_MAX_AGE_MS is from a round trip that was given up long ago (the server keeps a
   * switch for a few minutes only): it is dropped without asking, so a later visit shows nothing about it.
   */
  function takeResumeMark(): boolean {
    try {
      const left = sessionStorage.getItem(RESUME_MARK)
      if (left === null) return false
      sessionStorage.removeItem(RESUME_MARK)
      const age = Date.now() - Number(left)
      return Number.isFinite(age) && age >= 0 && age <= RESUME_MARK_MAX_AGE_MS
    } catch {
      return false
    }
  }

  /** Back from the second factor: ask the server to carry out the switch it kept, and show what it answers. */
  async function resumeKept(): Promise<void> {
    let status = 0
    let body: Record<string, unknown> = {}
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resume: true }),
      })
      status = res.status
      body = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>
    } catch {
      resumeError = $t('settings.modules.error.network')
      return
    }
    if (status === 201) return
    const moduleId = typeof body.moduleId === 'string' ? body.moduleId : null
    if (moduleId !== null && body.code === 'DPIA_REQUIRED') {
      openDpia(moduleId)
      return
    }
    const text = typeof body.error === 'string' && typeof body.code === 'string' ? body.error : $t('settings.modules.error.generic')
    if (moduleId !== null) setError(moduleId, text)
    else resumeError = text
  }

  // First load in the browser (an effect never runs during SSR, which renders the loading state). untrack:
  // the calls read component state, and the load must run once, not whenever that state changes. A kept
  // switch is resumed BEFORE the first list, so the list already shows it as pending.
  $effect(() => {
    untrack(() => {
      void (async () => {
        const reopen = takeReopenMark()
        if (takeResumeMark()) await resumeKept()
        await refresh()
        // back from the second factor that the warning asked for: open that module's warning again (once; if the
        // second factor is still missing, onDisable says so instead of leaving a second time)
        const m = reopen === null ? undefined : overview?.modules.find((x) => x.moduleId === reopen)
        if (m && m.enabled && m.pending.length === 0 && overview?.disableAvailable) await onDisable(m, true)
      })()
    })
  })

  // Poll while any request is pending; the timer is gone as soon as nothing is.
  $effect(() => {
    if (!pending) return
    const id = setInterval(() => void refresh(), pollMs)
    return () => clearInterval(id)
  })

  function setError(moduleId: string, text: string | null) {
    const next = { ...errors }
    if (text === null) delete next[moduleId]
    else next[moduleId] = text
    errors = next
  }

  function openDpia(moduleId: string) {
    dpiaFor = moduleId
    dpiaAnswer = ''
    dpiaRef = ''
  }

  type Sent = { ok: true } | { ok: false; code: string; text: string }

  async function send(payload: Record<string, unknown>): Promise<Sent> {
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await res.json().catch(() => ({}) as Record<string, unknown>)
      if (res.status === 201) return { ok: true }
      if (res.status === 401 && body?.error === 'STEP_UP_REQUIRED') return { ok: false, code: 'STEP_UP_REQUIRED', text: '' }
      return { ok: false, code: String(body?.code ?? 'ERROR'), text: String(body?.error ?? $t('settings.modules.error.generic')) }
    } catch {
      return { ok: false, code: 'NETWORK', text: $t('settings.modules.error.network') }
    }
  }

  async function enable(m: ModuleOverviewItem, dpia?: { requiresDpia: boolean; documentRef: string }) {
    busyId = m.moduleId
    setError(m.moduleId, null)
    const r = await send({ moduleId: m.moduleId, action: 'enable', ...(dpia ? { dpia } : {}) })
    busyId = null
    if (r.ok) {
      dpiaFor = null
      await refresh()
    } else if (r.code === 'STEP_UP_REQUIRED') {
      toStepUp()
    } else if (r.code === 'DPIA_REQUIRED') {
      openDpia(m.moduleId)
    } else {
      setError(m.moduleId, r.text)
    }
  }

  // Switching a module on inside its 30 days is the restore: the same request, no DPIA input.
  async function onRestore(m: ModuleOverviewItem) {
    busyId = m.moduleId
    setError(m.moduleId, null)
    const r = await send({ moduleId: m.moduleId, action: 'enable' })
    busyId = null
    if (r.ok) await refresh()
    else if (r.code === 'STEP_UP_REQUIRED') toStepUp()
    else setError(m.moduleId, r.text)
  }

  /** The sentence about the info mail: only once its step is done and it reached somebody. */
  function mailLineOf(k: KarenzView): string | null {
    const n = k.mail?.recipients ?? 0
    if (n < 1) return null
    return n === 1 ? $t('settings.modules.karenz.mail.one') : fillText($t('settings.modules.karenz.mail.many'), { count: n })
  }

  /** The alert about the info mail: the step failed, or some of its mails did. */
  function mailAlertOf(k: KarenzView): string | null {
    return k.mailFailed || (k.mail?.failed ?? 0) > 0 ? $t('settings.modules.karenz.mail.failed') : null
  }

  function onEnable(m: ModuleOverviewItem) {
    if (!m.dpiaRecorded) openDpia(m.moduleId)
    else void enable(m)
  }

  function submitDpia(m: ModuleOverviewItem) {
    void enable(m, { requiresDpia: dpiaAnswer === 'yes', documentRef: dpiaRef.trim() })
  }

  async function onDisable(m: ModuleOverviewItem, backFromSecondFactor = false) {
    busyId = m.moduleId
    setError(m.moduleId, null)
    try {
      const res = await fetch(`${API}?preview=${encodeURIComponent(m.moduleId)}`)
      const body = await res.json().catch(() => null)
      if (res.status === 401 && body?.error === 'STEP_UP_REQUIRED') {
        // The warning is where the switch-off is confirmed: the second factor comes first, the warning after it.
        // Back from it and still refused: say so, never a second round trip by itself.
        if (backFromSecondFactor) setError(m.moduleId, $t('settings.modules.error.stepUp'))
        else toStepUp(m.moduleId)
        return
      }
      if (!res.ok || !body?.success) {
        setError(m.moduleId, String(body?.error ?? $t('settings.modules.error.generic')))
        return
      }
      warning = { preview: body.data as ModuleDeletionPreview, busy: false, error: null }
    } catch {
      setError(m.moduleId, $t('settings.modules.error.network'))
    } finally {
      busyId = null
    }
  }

  async function confirmDisable(typed: string) {
    if (!warning) return
    const current = warning
    const { moduleId } = current.preview
    warning = { ...current, busy: true, error: null }
    const r = await send({ moduleId, action: 'disable', confirm: typed })
    if (r.ok) {
      warning = null
      await refresh()
    } else if (r.code === 'STEP_UP_REQUIRED') {
      toStepUp()
    } else if (warning && warning.preview.moduleId === moduleId) {
      // Re-check after the await: the warning may have been closed meanwhile; never rebuild it from null.
      warning = { ...warning, busy: false, error: r.text }
    }
  }
</script>

<div class="space-y-5 py-4" data-testid="tab-modules" lang={$lang}>
  <p class="text-sm text-ink-muted">{$t('settings.modules.intro')}</p>
  <p class="text-sm text-ink-muted" data-testid="modules-availability-note">{$t('settings.modules.availability')}</p>

  {#if resumeError}
    <p role="alert" class="rounded-md border border-rust/50 bg-rust-soft px-3 py-2 text-sm text-rust-ink" data-testid="module-resume-error">
      {resumeError}
    </p>
  {/if}

  {#if load === 'loading'}
    <p class="text-sm text-ink-muted" role="status">{$t('settings.modules.loading')}</p>
  {:else if load === 'notConfigured'}
    <p role="alert" class="rounded-md border border-rust/50 bg-rust-soft px-3 py-2 text-sm text-rust-ink">
      {$t('settings.modules.notConfigured')}
    </p>
  {:else if load === 'error' || !overview}
    <p role="alert" class="rounded-md border border-rust/50 bg-rust-soft px-3 py-2 text-sm text-rust-ink">
      {$t('settings.modules.loadError')}
    </p>
  {:else}
    {#if overview.problem}
      <p role="status" class="text-sm text-ink-muted">{overview.problem}</p>
    {/if}
    {#if stale}
      <p role="status" class="text-sm text-ink-muted">{$t('settings.modules.stale')}</p>
    {/if}

    <ul class="space-y-3" aria-label={$t('settings.modules.list')}>
      {#each overview.modules as m (m.moduleId)}
        {@const request = m.pending[0]}
        <li class="space-y-3 rounded-lg border border-border p-4" data-module={m.moduleId}>
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="space-y-1">
              <h3 class="text-sm font-semibold">{m.label}</h3>
              <p class="text-xs text-ink-muted">
                <span>{m.enabled ? $t('settings.modules.state.on') : $t('settings.modules.state.off')}</span>
                ·
                <span>{m.dpiaRecorded ? $t('settings.modules.dpia.recorded') : $t('settings.modules.dpia.missing')}</span>
              </p>
              {#if m.denied}
                <p class="text-xs text-rust-ink">{fillText($t('settings.modules.denied'), { reason: m.denied })}</p>
              {/if}
            </div>

            {#if !m.denied}
              {#if m.karenz}
                <!-- inside its 30 days the module is restored (or waits for its deletion) from the status block below -->
              {:else if m.enabled}
                {#if overview.disableAvailable}
                  <Button variant="outline" disabled={!!request || busyId === m.moduleId} onclick={() => onDisable(m)}>
                    {$t('settings.modules.disable')}
                  </Button>
                {:else}
                  <Button variant="outline" disabled>{$t('settings.modules.disable.soon')}</Button>
                {/if}
              {:else}
                <Button disabled={!!request || busyId === m.moduleId} onclick={() => onEnable(m)}>
                  {busyId === m.moduleId ? $t('settings.modules.submitting') : $t('settings.modules.enable')}
                </Button>
              {/if}
            {/if}
          </div>

          {#if request}
            <ModuleSwitchNotice moduleLabel={m.label} action={request.action} state={request.state} outcome={m.lastFailure} outcomeIsRaw={m.lastFailureIsRaw} />
          {:else if m.lastFailure}
            <ModuleSwitchNotice moduleLabel={m.label} action="enable" state="failed" outcome={m.lastFailure} outcomeIsRaw={m.lastFailureIsRaw} />
          {/if}

          {#if m.karenz}
            {#if !request && m.karenz.state !== 'restoring'}
              <ModuleSwitchNotice
                moduleLabel={m.label}
                action="disable"
                state="applied"
                mailLine={mailLineOf(m.karenz)}
                mailAlert={mailAlertOf(m.karenz)}
              />
            {/if}
            <KarenzStatus karenz={m.karenz} busy={!!request || busyId === m.moduleId} onrestore={() => onRestore(m)} />
          {/if}

          {#if errors[m.moduleId]}
            <p role="alert" class="text-sm font-medium text-rust">{errors[m.moduleId]}</p>
          {/if}

          {#if dpiaFor === m.moduleId}
            <form
              class="space-y-3 rounded-md border border-border bg-surface-2 p-3"
              onsubmit={(e) => {
                e.preventDefault()
                submitDpia(m)
              }}
            >
              <p class="text-sm font-medium">{fillText($t('settings.modules.dpia.legend'), { module: m.label })}</p>
              <p class="text-xs text-ink-muted">{$t('settings.modules.dpia.hint')}</p>
              <div class="space-y-1">
                <Label for={`dpia-answer-${m.moduleId}`}>{$t('settings.modules.dpia.required.label')}</Label>
                <select
                  id={`dpia-answer-${m.moduleId}`}
                  bind:value={dpiaAnswer}
                  class="h-10 w-full rounded-md border border-border bg-paper px-3 text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <option value="">{$t('settings.modules.dpia.choose')}</option>
                  <option value="yes">{$t('settings.modules.dpia.yes')}</option>
                  <option value="no">{$t('settings.modules.dpia.no')}</option>
                </select>
              </div>
              <div class="space-y-1">
                <Label for={`dpia-ref-${m.moduleId}`}>{$t('settings.modules.dpia.ref.label')}</Label>
                <Input id={`dpia-ref-${m.moduleId}`} bind:value={dpiaRef} maxlength={500} autocomplete="off" />
              </div>
              <div class="flex justify-end gap-2">
                <Button type="button" variant="outline" onclick={() => (dpiaFor = null)}>{$t('settings.modules.dpia.cancel')}</Button>
                <Button type="submit" disabled={busyId === m.moduleId || dpiaAnswer === '' || dpiaRef.trim() === ''}>
                  {$t('settings.modules.dpia.submit')}
                </Button>
              </div>
            </form>
          {/if}

          {#if warning && warning.preview.moduleId === m.moduleId}
            <ModuleOffWarning
              preview={warning.preview}
              busy={warning.busy}
              error={warning.error}
              onconfirm={confirmDisable}
              oncancel={() => (warning = null)}
            />
          {/if}
        </li>
      {/each}
    </ul>

    <!-- what the customer has that the council cannot switch: state only, no control -->
    <OperatorModuleList modules={overview.operatorModules ?? []} />

    <!-- what exists in the catalogue but cannot run for this customer, each with its reason: no control -->
    <UnavailableModuleList modules={overview.unavailableModules ?? []} />
  {/if}
</div>
