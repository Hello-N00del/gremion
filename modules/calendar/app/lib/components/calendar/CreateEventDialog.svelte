<script lang="ts">
  import { t } from '$lib/i18n'
  import { m } from '$lib/i18n/paraglide/messages.js'
  import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '$lib/components/ui/dialog'
  import { Button } from '$lib/components/ui/button'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'
  import DateTimeFieldDe from './DateTimeFieldDe.svelte'
  import { switchLocalKind } from './german-datetime'
  import { eventTypeLabel } from './event-type-label'
  import { loadEvents, visibleRange, type CalendarViewEvent } from '$lib/stores/calendar'
  import { toast } from 'svelte-sonner'
  import { onMount, untrack } from 'svelte'
  import { get } from 'svelte/store'

  interface EventType {
    id: string
    name: string
    color: string
    isSystem?: boolean
  }
  interface Committee {
    id: string
    name: string
    visibility?: 'all_members' | 'committee_only'
  }

  type Frequency = 'daily' | 'weekly' | 'monthly' | 'yearly'

  // The event as the server stores it (GET /api/calendar/events/:id): the series itself for a
  // repeating event, not the occurrence that was clicked.
  interface StoredEvent {
    title: string
    description: string | null
    location: string | null
    startAt: string
    endAt: string
    allDay: boolean
    eventTypeId: string | null
    committeeIds: string[]
    isPublic?: boolean
    recurrence: {
      frequency: Frequency
      interval: number
      until: string | null
      count: number | null
      byday: string[] | null
      exceptions: string[] | null
    } | null
  }

  interface Props {
    open: boolean
    prefillDate?: Date
    /**
     * Edit this event instead of creating one. Only its id is used: the form is filled from
     * the stored event, which is read when the form opens.
     */
    event?: CalendarViewEvent | null
    onClose?: () => void
    /** Called after an edit was saved and the events were reloaded. */
    onSaved?: () => void
  }

  let { open, prefillDate, event = null, onClose, onSaved }: Props = $props()

  const editId = untrack(() => event?.id ?? null)
  const isEdit = editId !== null

  function toLocalInput(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  const now = $derived(prefillDate ?? new Date())
  const oneHourLater = $derived(new Date(now.getTime() + 3600000))

  let title = $state('')
  let description = $state('')
  let location = $state('')
  let startAt = $state(untrack(() => toLocalInput(now)))
  let endAt = $state(untrack(() => toLocalInput(oneHourLater)))
  let allDay = $state(false)
  let eventTypeId = $state<string>('')
  let committeeIds = $state<string[]>([])
  let recurrenceFreq = $state<'' | Frequency>('')
  let recurrenceInterval = $state(1)
  let recurrenceEndMode = $state<'never' | 'count' | 'until'>('never')
  let recurrenceCount = $state(10)
  let recurrenceUntil = $state('')
  let recurrenceByday = $state<string[]>([])
  let saving = $state(false)
  let isPublic = $state(false)

  let eventTypes = $state<EventType[]>([])
  let committees = $state<Committee[]>([])

  // Edit mode: the exceptions of a series have no control in the form; they are carried over so
  // a save never drops them.
  let recurrenceExceptions = $state<string[] | null>(null)
  let wasSeries = $state(false)
  let loadingEvent = $state(isEdit)
  let loadFailed = $state(false)
  // What the form held when it was filled; a save sends only what differs from it.
  let initial: {
    title: string
    description: string
    location: string
    allDay: boolean
    startAt: string
    endAt: string
    eventTypeId: string
    committeeIds: string[]
    recurrence: string
  } | null = null

  // The all-day dates are civil days; the Europe/Berlin day of the stored instant is the day that
  // was typed (create sends the picked date at UTC midnight, which is the same Berlin day).
  const berlinDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })

  function fieldValue(iso: string, isAllDay: boolean): string {
    const d = new Date(iso)
    return isAllDay ? berlinDay.format(d) : toLocalInput(d)
  }

  function applyStored(m: StoredEvent) {
    title = m.title
    description = m.description ?? ''
    location = m.location ?? ''
    allDay = m.allDay
    startAt = fieldValue(m.startAt, m.allDay)
    endAt = fieldValue(m.endAt, m.allDay)
    eventTypeId = m.eventTypeId ?? ''
    committeeIds = [...m.committeeIds]
    // Read for the line about who sees the date; an edit never sends it.
    isPublic = m.isPublic === true
    const r = m.recurrence
    wasSeries = r !== null
    if (r) {
      recurrenceFreq = r.frequency
      recurrenceInterval = r.interval
      recurrenceByday = r.byday ? [...r.byday] : []
      recurrenceExceptions = r.exceptions ? [...r.exceptions] : null
      if (r.count !== null) {
        recurrenceEndMode = 'count'
        recurrenceCount = r.count
      } else if (r.until) {
        recurrenceEndMode = 'until'
        recurrenceUntil = berlinDay.format(new Date(r.until))
      }
    }
    initial = {
      title,
      description,
      location,
      allDay,
      startAt,
      endAt,
      eventTypeId,
      committeeIds: [...committeeIds],
      recurrence: JSON.stringify(buildRecurrencePayload()),
    }
  }

  async function loadStored() {
    try {
      const res = await fetch(`/api/calendar/events/${editId}`)
      const body = res.ok ? await res.json() : null
      if (!body?.success || !body.data) throw new Error('not loaded')
      applyStored(body.data as StoredEvent)
    } catch {
      loadFailed = true
      formError = $t('calendar.eventWasNotLoaded')
    } finally {
      loadingEvent = false
    }
  }

  onMount(async () => {
    if (isEdit) void loadStored()
    try {
      // The list leaves out the type "Wahl" while elections is off; an event that already has it keeps it in the list.
      const keepType = untrack(() => event?.eventTypeId ?? null)
      const [typesRes, committeesRes] = await Promise.all([
        fetch(keepType ? `/api/calendar/event-types?keep=${encodeURIComponent(keepType)}` : '/api/calendar/event-types'),
        fetch('/api/governance/committees'),
      ])
      const typesJson = await typesRes.json()
      if (typesJson.success) eventTypes = typesJson.data
      const commJson = await committeesRes.json()
      if (commJson.success) {
        committees = (commJson.data as Committee[]).map(
          (c) => ({ id: c.id, name: c.name, visibility: c.visibility }),
        )
      }
    } catch {
      // non-fatal — render without selectors
    }
  })

  // An all-day event holds dates only: carry the typed values over to the
  // other kind, so flipping the switch never blanks the fields.
  function setAllDay(next: boolean) {
    allDay = next
    startAt = switchLocalKind(startAt, next)
    endAt = switchLocalKind(endAt, next)
  }

  function toggleCommittee(id: string) {
    committeeIds = committeeIds.includes(id)
      ? committeeIds.filter((c) => c !== id)
      : [...committeeIds, id]
  }

  // Who sees the date (the server's rule: lib/server/calendar/event-visibility.ts) is said in two cases:
  // every chosen committee is not public and the event is not in the shared calendar, or public and not public
  // committees are chosen together, where everybody signed in sees it.
  const chosenVisibility = $derived(committeeIds.map((id) => committees.find((c) => c.id === id)?.visibility))
  const committeeOnlyDate = $derived(
    !isPublic && chosenVisibility.length > 0 && chosenVisibility.every((v) => v === 'committee_only'),
  )
  const mixedDate = $derived(
    chosenVisibility.includes('committee_only') && chosenVisibility.includes('all_members'),
  )

  function toggleByday(day: string) {
    recurrenceByday = recurrenceByday.includes(day)
      ? recurrenceByday.filter((d) => d !== day)
      : [...recurrenceByday, day]
  }

  function buildRecurrencePayload() {
    if (!recurrenceFreq) return null
    return {
      frequency: recurrenceFreq,
      interval: Math.max(1, recurrenceInterval),
      until:
        recurrenceEndMode === 'until' && recurrenceUntil
          ? new Date(recurrenceUntil).toISOString()
          : null,
      count: recurrenceEndMode === 'count' ? recurrenceCount : null,
      byday:
        recurrenceFreq === 'weekly' && recurrenceByday.length > 0
          ? recurrenceByday
          : null,
      exceptions: recurrenceExceptions,
    }
  }

  // startAt/endAt are '' while a field holds text that is not a real German date.
  const datesValid = $derived(startAt !== '' && endAt !== '')
  // With 'Am' chosen the end date must be a real date: an empty value (text the
  // reader refused, or nothing typed) would otherwise save an endless series.
  const recurrenceValid = $derived(
    !recurrenceFreq || recurrenceEndMode !== 'until' || recurrenceUntil !== '',
  )

  // The reasons a save is refused show once Speichern was pressed, and go away
  // as soon as the field is right, so the button itself never has to be dead.
  let attempted = $state(false)
  let formError = $state('')
  const titleError = $derived(attempted && title.trim() === '' ? $t('calendar.pleaseEnterTitle') : '')
  // An end equal to the start stays valid: an all-day event is one date.
  const endError = $derived(
    attempted && datesValid && new Date(endAt).getTime() < new Date(startAt).getTime()
      ? $t('calendar.endMustNotBe')
      : '',
  )

  async function save() {
    if (!datesValid || !recurrenceValid) return
    attempted = true
    formError = ''
    if (title.trim() === '') {
      document.getElementById('ce-title')?.focus()
      return
    }
    if (new Date(endAt).getTime() < new Date(startAt).getTime()) return
    if (isEdit) {
      await saveEdit()
      return
    }
    saving = true
    try {
      const res = await fetch('/api/calendar/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          description: description || null,
          location: location || null,
          startAt: new Date(startAt).toISOString(),
          endAt: new Date(endAt).toISOString(),
          allDay,
          eventTypeId: eventTypeId || null,
          isPublic,
          committeeIds,
          recurrence: buildRecurrencePayload(),
        }),
      })
      const json = await res.json()
      if (!json.success) throw new Error(json.error ?? $t('messages.error'))
      toast.success($t('calendar.eventCreated'))
      const { from, to } = get(visibleRange)
      await loadEvents(from, to)
      onClose?.()
    } catch (e) {
      // Shown in the dialog, which stays open, instead of a toast behind it.
      formError = e instanceof Error ? e.message : $t('calendar.errorWhileSaving')
    } finally {
      saving = false
    }
  }

  // The fields that differ from what the form was filled with. A field the form has no control
  // for (publishing, a series' exceptions) is never part of it, and the times and the rule are
  // sent together for a series: the update route moves a series only with its rule in the body.
  function changedFields(from: NonNullable<typeof initial>): Record<string, unknown> {
    const changes: Record<string, unknown> = {}
    if (title !== from.title) changes.title = title
    if (description !== from.description) changes.description = description || null
    if (location !== from.location) changes.location = location || null
    if (eventTypeId !== from.eventTypeId) changes.eventTypeId = eventTypeId || null
    const sameUnits =
      committeeIds.length === from.committeeIds.length &&
      committeeIds.every((id) => from.committeeIds.includes(id))
    if (!sameUnits) changes.committeeIds = committeeIds
    const timesChanged = allDay !== from.allDay || startAt !== from.startAt || endAt !== from.endAt
    if (timesChanged) {
      changes.startAt = new Date(startAt).toISOString()
      changes.endAt = new Date(endAt).toISOString()
      if (allDay !== from.allDay) changes.allDay = allDay
    }
    const rule = buildRecurrencePayload()
    if (JSON.stringify(rule) !== from.recurrence || (timesChanged && rule !== null)) {
      changes.recurrence = rule
    }
    return changes
  }

  // The update route answers in English; the person reads German.
  async function refusalText(res: Response): Promise<string> {
    let serverText: unknown = null
    try {
      serverText = ((await res.json()) as { error?: unknown }).error
    } catch {
      // no JSON body: the status alone decides
    }
    if (res.status === 403) return $t('calendar.notAllowedEditEvent')
    if (res.status === 404) return $t('calendar.eventNoLongerExists')
    // The server answers in the person's locale; the text it sends is the catalogue sentence, in either language.
    if (res.status === 400 && (serverText === m['calendar.endMustNotBe']({}, { locale: 'de' }) || serverText === m['calendar.endMustNotBe']({}, { locale: 'en' }))) {
      return $t('calendar.endMustNotBe')
    }
    if (res.status === 400) return $t('calendar.dataNotValidPlease')
    if (res.status === 409) {
      return $t('calendar.changeCannotBeSaved')
    }
    return $t('calendar.eventWasNotSaved2')
  }

  async function reloadList() {
    try {
      const { from, to } = get(visibleRange)
      await loadEvents(from, to)
    } catch {
      // the list catches up with the next load
    }
  }

  async function saveEdit() {
    if (!initial) return
    const changes = changedFields(initial)
    if (Object.keys(changes).length === 0) {
      onClose?.()
      return
    }
    saving = true
    try {
      const res = await fetch(`/api/calendar/events/${editId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes),
      })
      if (!res.ok) {
        formError = await refusalText(res)
        // The event is gone, and the list behind the form still shows it.
        if (res.status === 404) await reloadList()
        return
      }
      toast.success($t('calendar.eventSaved'))
      await reloadList()
      onSaved?.()
      onClose?.()
    } catch {
      formError = $t('calendar.eventWasNotSaved')
    } finally {
      saving = false
    }
  }

  const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
</script>

<!--
  The dialog never grows past the window: its height is capped to the viewport
  and the form body is the only part that scrolls, so the title and the
  buttons stay in view (E2E finding 14).
-->
<Dialog {open} onClose={onClose} class="ce-dialog">
  <DialogHeader>
    <DialogTitle>{isEdit ? $t('calendar.editEvent') : $t('calendar.createEvent2')}</DialogTitle>
  </DialogHeader>
  <div data-dialog-body class="ce-body space-y-4">
    {#if loadingEvent}
      <p class="text-sm text-ink-muted" role="status">{$t('calendar.loadingEvent')}</p>
    {/if}
    {#if wasSeries}
      <p class="rounded-md bg-surface-2 px-3 py-2 text-sm text-ink-muted" data-series-note>
        {$t('calendar.eventRepeatsChangesApply')}
      </p>
    {/if}
    <div class="space-y-4" hidden={loadingEvent || loadFailed}>
    <div class="space-y-1">
      <Label for="ce-title">{$t('elections.title')}</Label>
      <Input
        id="ce-title"
        bind:value={title}
        placeholder={$t('calendar.eventTitle')}
        aria-invalid={titleError ? 'true' : undefined}
        aria-describedby={titleError ? 'ce-title-error' : undefined}
      />
      {#if titleError}
        <p id="ce-title-error" role="alert" class="ce-error">{titleError}</p>
      {/if}
    </div>

    <div class="space-y-1">
      <Label for="ce-location">{$t('calendar.place')}</Label>
      <Input id="ce-location" bind:value={location} placeholder={$t('members.placeOptional')} />
    </div>

    <div class="flex items-center gap-2">
      <input
        type="checkbox"
        id="ce-allday"
        checked={allDay}
        onchange={(e) => setAllDay(e.currentTarget.checked)}
      />
      <Label for="ce-allday">{$t('calendar.allDay')}</Label>
    </div>

    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div class="space-y-1">
        <Label for="ce-start">{$t('calendar.start')}</Label>
        <DateTimeFieldDe id="ce-start" label={$t('calendar.start')} dateOnly={allDay} bind:value={startAt} />
      </div>
      <div class="space-y-1">
        <Label for="ce-end">{$t('calendar.end')}</Label>
        <DateTimeFieldDe id="ce-end" label={$t('calendar.end')} dateOnly={allDay} bind:value={endAt} error={endError} />
      </div>
    </div>

    <div class="space-y-1">
      <Label for="ce-type">{$t('calendar.eventType')}</Label>
      <select
        id="ce-type"
        bind:value={eventTypeId}
        class="flex h-10 w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-sm"
      >
        <option value="">{$t('calendar.selectType')}</option>
        {#each eventTypes as type (type.id)}
          <option value={type.id}>{eventTypeLabel(type, $t)}</option>
        {/each}
      </select>
    </div>

    {#if committees.length > 0}
      <div class="space-y-1">
        <Label>{$t('nav.members')}</Label>
        <div class="flex flex-wrap gap-2 rounded-md border p-2">
          {#each committees as c (c.id)}
            <label class="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                aria-label={c.name}
                checked={committeeIds.includes(c.id)}
                onchange={() => toggleCommittee(c.id)}
              />
              {c.name}
            </label>
          {/each}
        </div>
        {#if committeeIds.length > 1}
          <p class="text-xs text-ink-muted">
            {$t('calendar.severalCommitteesSharedEvent')}
          </p>
        {/if}
        {#if committeeOnlyDate}
          <p class="text-xs text-ink-muted">{$t('calendar.onlyCommitteeSeesDate')}</p>
        {/if}
        {#if mixedDate}
          <p class="text-xs text-ink-muted">{$t('calendar.everybodySeesDate')}</p>
        {/if}
      </div>
    {/if}

    <div class="space-y-1">
      <Label for="ce-recur">{$t('calendar.repeat')}</Label>
      <select
        id="ce-recur"
        bind:value={recurrenceFreq}
        class="flex h-10 w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-sm"
      >
        <option value="">{$t('calendar.none')}</option>
        <option value="daily">{$t('calendar.daily')}</option>
        <option value="weekly">{$t('calendar.weekly')}</option>
        <option value="monthly">{$t('calendar.monthly')}</option>
        <option value="yearly">{$t('calendar.yearly')}</option>
      </select>
    </div>

    {#if recurrenceFreq}
      <div class="space-y-2 rounded-md border p-3 text-sm">
        <div class="flex items-center gap-2">
          <Label for="ce-interval" class="shrink-0">{$t('calendar.every')}</Label>
          <Input
            id="ce-interval"
            type="number"
            inputmode="numeric"
            min={1}
            max={99}
            bind:value={recurrenceInterval}
            class="w-20"
          />
          <span>
            {recurrenceFreq === 'daily' ? $t('calendar.unitDays')
              : recurrenceFreq === 'weekly' ? $t('calendar.unitWeeks')
              : recurrenceFreq === 'monthly' ? $t('calendar.unitMonths') : $t('calendar.unitYears')}
          </span>
        </div>

        {#if recurrenceFreq === 'weekly'}
          <div class="flex flex-wrap gap-1">
            {#each WEEKDAYS as d (d)}
              <button
                type="button"
                class="rounded border px-2 py-1 text-xs {recurrenceByday.includes(d) ? 'bg-accent text-paper' : ''}"
                onclick={() => toggleByday(d)}
              >
                {d}
              </button>
            {/each}
          </div>
        {/if}

        <div class="space-y-1">
          <Label>{$t('calendar.end')}</Label>
          <div class="flex flex-wrap items-center gap-2">
            <label class="flex items-center gap-1">
              <input
                type="radio"
                bind:group={recurrenceEndMode}
                value="never"
              />
              {$t('calendar.never')}
            </label>
            <label class="flex items-center gap-1">
              <input
                type="radio"
                bind:group={recurrenceEndMode}
                value="count"
              />
              {$t('calendar.after')}
              <Input
                type="number"
                inputmode="numeric"
                min={1}
                max={999}
                bind:value={recurrenceCount}
                class="w-20"
              />
              {$t('calendar.repetitions')}
            </label>
            <div class="flex items-start gap-1">
              <label class="flex h-10 items-center gap-1">
                <input
                  type="radio"
                  bind:group={recurrenceEndMode}
                  value="until"
                />
                {$t('calendar.on')}
              </label>
              <DateTimeFieldDe
                id="ce-until"
                label={$t('calendar.repetitionEnds')}
                inputLabel={$t('calendar.repetitionEnds')}
                dateOnly
                bind:value={recurrenceUntil}
                class="ce-until"
              />
            </div>
          </div>
        </div>
      </div>
    {/if}

    <div class="space-y-1">
      <Label for="ce-desc">{$t('members.new.description')}</Label>
      <textarea
        id="ce-desc"
        bind:value={description}
        class="flex min-h-[80px] w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-sm"
        placeholder={$t('calendar.descriptionOptional')}
      ></textarea>
    </div>
    </div>
  </div>
  <!-- One grid row for the refusal and the buttons: the dialog grid has three rows. -->
  <div>
    {#if formError}
      <p role="alert" class="ce-error ce-form-error">{formError}</p>
    {/if}
    <DialogFooter>
      <Button variant="outline" onclick={onClose}>{$t('members.new.cancel')}</Button>
      <Button onclick={save} disabled={!datesValid || !recurrenceValid || saving || loadingEvent || loadFailed}>
        {saving ? $t('calendar.saving') : $t('settings.general.save')}
      </Button>
    </DialogFooter>
  </div>
</Dialog>

<style>
  /* The classes below are plain CSS on purpose: the layout fix must not depend
     on a utility class that the stylesheet build might not generate for this
     module. */
  :global(.ce-dialog) {
    /* Centred on the whole screen, so both ends give up the larger of the top and bottom insets. */
    max-height: calc(100dvh - 2rem - 2 * max(env(safe-area-inset-top, 0px), env(safe-area-inset-bottom, 0px)));
    grid-template-rows: auto minmax(0, 1fr) auto;
  }
  :global(.ce-until) {
    width: 16rem;
    max-width: 100%;
  }
  .ce-error {
    margin: 0;
    font-size: 0.75rem;
    color: var(--rust);
  }
  .ce-form-error {
    padding: 0 0.25rem 0.5rem;
  }
  .ce-body {
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0.5rem 0.25rem 0.5rem 0;
  }
</style>
