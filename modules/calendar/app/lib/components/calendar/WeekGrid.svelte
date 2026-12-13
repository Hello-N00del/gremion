<script lang="ts">
  import { currentIntlTag } from '$lib/i18n/format'
  import { t } from '$lib/i18n'
  import { eventButtonName } from './event-button-name'
  import {
    calendarEvents,
    calendarDate,
    type CalendarViewEvent,
  } from '$lib/stores/calendar'

  interface Props {
    onEventClick?: (event: CalendarViewEvent) => void
  }

  let { onEventClick }: Props = $props()

  const HOURS = Array.from({ length: 24 }, (_, i) => i)

  function getWeekDays(anchor: Date): Date[] {
    const day = anchor.getDay()
    const diff = day === 0 ? -6 : 1 - day
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(anchor)
      d.setDate(anchor.getDate() + diff + i)
      d.setHours(0, 0, 0, 0)
      return d
    })
  }

  function allDayEvents(): CalendarViewEvent[] {
    return $calendarEvents.filter((e) => e.allDay)
  }

  function eventsOnDay(day: Date): CalendarViewEvent[] {
    return $calendarEvents.filter((e) => {
      if (e.allDay) return false
      const d = new Date(e.dtstart)
      return (
        d.getFullYear() === day.getFullYear() &&
        d.getMonth() === day.getMonth() &&
        d.getDate() === day.getDate()
      )
    })
  }

  function topPct(ev: CalendarViewEvent): string {
    const h = ev.dtstart.getHours() + ev.dtstart.getMinutes() / 60
    return ((h / 24) * 100).toFixed(2) + '%'
  }

  function heightPct(ev: CalendarViewEvent): string {
    const diff = (ev.dtend.getTime() - ev.dtstart.getTime()) / 3600000
    return ((Math.max(diff, 0.25) / 24) * 100).toFixed(2) + '%'
  }

  function gradient(ev: CalendarViewEvent): string {
    return `linear-gradient(90deg, ${ev.colour.primary} 0%, ${ev.colour.primary} 50%, ${ev.colour.secondary} 50%, ${ev.colour.secondary} 100%)`
  }
</script>

<div class="wk w-full overflow-x-auto">
  {#if allDayEvents().length > 0}
    <div class="flex border-b">
      <div class="w-12 shrink-0"></div>
      <div class="flex-1 flex gap-1 p-1 flex-wrap">
        <!-- F1-FIX-08 (S1c#12): the API expands a recurring series into occurrences
             that share the series id; this row lists the whole fetched window, so
             the key includes the start (per-day lists below stay keyed by id). -->
        {#each allDayEvents() as ev (`${ev.id}@${ev.dtstart.getTime()}`)}
          <button
            class="rounded px-1 text-xs text-white truncate max-w-[160px] max-sm:min-h-[var(--touch-target-min)] max-sm:min-w-[var(--touch-target-min)]"
            style="background: {gradient(ev)}"
            aria-label={eventButtonName(ev, $t('calendar.allDay'))}
            onclick={() => onEventClick?.(ev)}
          >{ev.title}</button>
        {/each}
      </div>
    </div>
  {/if}

  <div class="flex">
    <div class="w-12 shrink-0 relative" style="height: calc(var(--wk-hour) * {HOURS.length})">
      {#each HOURS as h (h)}
        <div class="absolute right-1 text-[10px] text-ink-muted" style="top: calc(var(--wk-hour) * {h})">
          {String(h).padStart(2, '0')}:00
        </div>
      {/each}
    </div>

    {#each getWeekDays($calendarDate) as day (day.toISOString())}
      <div class="flex-1 border-l relative" style="height: calc(var(--wk-hour) * {HOURS.length}); min-width: 80px">
        <div class="text-[10px] text-center font-medium py-0.5 border-b sticky top-0 bg-paper">
          {new Intl.DateTimeFormat(currentIntlTag(), { weekday: 'short', day: 'numeric' }).format(day)}
        </div>
        {#each HOURS as _ (_)}
          <div class="border-b" style="height: var(--wk-hour)"></div>
        {/each}
        {#each eventsOnDay(day) as ev (ev.id)}
          <button
            class="wk-ev absolute rounded overflow-hidden text-[10px] text-white"
            style="top: calc(24px + {topPct(ev)}); height: max(24px, {heightPct(ev)}); background: {gradient(ev)}"
            aria-label={eventButtonName(ev, $t('calendar.allDay'))}
            onclick={() => onEventClick?.(ev)}
          >
            {ev.title}
          </button>
        {/each}
      </div>
    {/each}
  </div>
</div>

<style>
  /* One hour is 48 px, as it always was. */
  .wk { --wk-hour: 48px; }
  /* The side offsets and padding are set here, not by utility classes: the module sources are copied into the app
     (an overlay) and are not guaranteed to be scanned for utilities, and without left/right/margin the button
     shrinks to its text instead of filling its column. */
  .wk-ev { left: 0; right: 0; margin-inline: 0.125rem; padding-inline: 0.25rem; }
  /* Phones (below 640 px): every event is a 44 x 44 touch target (operator rule). The hour is taller (88 px) so that a
     half hour is 44 px: two back-to-back half hours then sit side by side instead of the second covering the first.
     An event shorter than half an hour is still 44 px tall and so covers the start of an event that begins within
     the next half hour (the grid has no column layout for simultaneous events, on any width). */
  @media (max-width: 639.98px) {
    .wk { --wk-hour: 88px; }
    .wk-ev { min-height: var(--touch-target-min); min-width: var(--touch-target-min); }
  }
</style>
