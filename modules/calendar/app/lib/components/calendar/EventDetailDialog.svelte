<script lang="ts">
  import { currentIntlTag } from '$lib/i18n/format'
  import { t } from '$lib/i18n'
  import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '$lib/components/ui/dialog'
  import { Button } from '$lib/components/ui/button'
  import type { CalendarViewEvent } from '$lib/stores/calendar'
  import { eventTypeLabel } from './event-type-label'
  import { deleteRequest } from '$lib/auth/sign-in-again'

  interface Props {
    event: CalendarViewEvent | null
    readonly: boolean
    onClose?: () => void
    onDeleted?: () => void
    /** "Bearbeiten": the page opens the form for this event (and closes these details). */
    onEdit?: (event: CalendarViewEvent) => void
    /** The units (committees) the page knows, to name the ones an event belongs to. */
    committees?: Array<{ key: string; label: string }>
    /** The tenant's word for one unit / several units. */
    committeeLabel?: string
    committeesLabel?: string
  }

  let {
    event,
    readonly,
    onClose,
    onDeleted,
    onEdit,
    committees = [],
    committeeLabel,
    committeesLabel,
  }: Props = $props()

  // An id the page does not know (a unit the list lacks) is left out rather than shown as a raw id.
  const unitNames = $derived(
    (event?.committeeIds ?? [])
      .map((id) => committees.find((c) => c.key === id)?.label)
      .filter((name): name is string => !!name),
  )

  const open = $derived(event !== null)

  function formatDt(d: Date, allDay: boolean): string {
    if (allDay) {
      return new Intl.DateTimeFormat(currentIntlTag(), { dateStyle: 'full' }).format(d)
    }
    return new Intl.DateTimeFormat(currentIntlTag(), {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: 'Europe/Berlin',
    }).format(d)
  }

  // "Löschen" only asks; the event goes when the second step is confirmed.
  let confirmingDelete = $state(false)
  let deleting = $state(false)
  let deleteError = $state('')

  // A different event (or none) starts without a pending question.
  $effect(() => {
    void event?.id
    confirmingDelete = false
    deleteError = ''
  })

  async function handleDelete() {
    if (!event || deleting) return
    deleting = true
    deleteError = ''
    try {
      const res = await deleteRequest(`/api/calendar/events/${event.id}`)
      if (!res) return
      // 404: the event is already gone, so the list is reloaded as after a delete.
      if (!res.ok && res.status !== 404) {
        deleteError = $t('calendar.eventWasNotDeleted2')
        return
      }
      confirmingDelete = false
      onDeleted?.()
      onClose?.()
    } catch {
      deleteError = $t('calendar.eventWasNotDeleted')
    } finally {
      deleting = false
    }
  }

  const mayEdit = $derived(!readonly && event !== null && !event.readOnly)
</script>

<Dialog {open} onClose={onClose}>
  {#if event}
    <DialogHeader>
      <DialogTitle>
        <span class="inline-flex items-center gap-2">
          <span
            class="h-3 w-3 rounded-sm"
            style="background: linear-gradient(90deg, {event.colour.primary} 50%, {event.colour.secondary} 50%)"
            aria-hidden="true"
          ></span>
          {event.title}
        </span>
      </DialogTitle>
    </DialogHeader>
    <div class="py-4 space-y-2 text-sm">
      <div><span class="font-medium">{$t('calendar.start2')}</span> {formatDt(event.dtstart, event.allDay)}</div>
      <div><span class="font-medium">{$t('elections.end')}</span> {formatDt(event.dtend, event.allDay)}</div>
      {#if event.location}
        <div><span class="font-medium">{$t('calendar.place2')}</span> {event.location}</div>
      {/if}
      {#if event.eventTypeName}
        <div><span class="font-medium">{$t('calendar.type')}</span> {eventTypeLabel({ name: event.eventTypeName }, $t)}</div>
      {/if}
      {#if unitNames.length > 0}
        <div>
          <span class="font-medium">{unitNames.length === 1 ? (committeeLabel ?? $t('committee.kind.generic')) : (committeesLabel ?? $t('members.title'))}:</span>
          {unitNames.join(', ')}
        </div>
      {/if}
      {#if event.description}
        <div class="whitespace-pre-wrap"><span class="font-medium">{$t('calendar.description')}</span> {event.description}</div>
      {/if}
      {#if event.readOnly}
        <div class="rounded-md bg-surface-2 px-2 py-1 text-xs text-ink-muted">
          {$t('calendar.automaticallyCreatedEventRead', { source: event.source })}
        </div>
      {/if}
    </div>
    {#if confirmingDelete}
      <div class="space-y-3 border-t border-border pt-3">
        <p class="text-sm text-ink-muted">
          {$t('calendar.eventWillBeDeleted', { title: event.title })}
        </p>
        {#if deleteError}
          <p class="text-sm text-rust" role="alert">{deleteError}</p>
        {/if}
        <DialogFooter>
          <Button variant="destructive" size="sm" disabled={deleting} onclick={handleDelete}>{$t('protocols.deletePermanently')}</Button>
          <Button variant="outline" size="sm" disabled={deleting} onclick={() => (confirmingDelete = false)}>{$t('protocols.doNotDelete')}</Button>
        </DialogFooter>
      </div>
    {:else}
      <DialogFooter>
        <a
          href={`/calendar/invite/${event.id}`}
          class="text-sm text-accent underline"
        >
          {$t('calendar.generateInvitation')}
        </a>
        {#if mayEdit}
          <Button variant="outline" size="sm" onclick={() => event && onEdit?.(event)}>{$t('protocols.edit')}</Button>
          <Button variant="destructive" size="sm" onclick={() => (confirmingDelete = true)}>{$t('members.action.delete')}</Button>
        {/if}
        <Button variant="outline" size="sm" onclick={onClose}>{$t('palette.hint.close')}</Button>
      </DialogFooter>
    {/if}
  {/if}
</Dialog>
