<script lang="ts">
  // The fields of a date poll whose winning date is entered into the calendar: the title of the event, the
  // dates to choose from, how long it takes and where it is. The dialog around it holds the values.
  import { tick } from 'svelte'
  import { t } from '$lib/i18n'
  import { Button } from '$lib/components/ui/button'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'
  import {
    differsFromGermanTime,
    MAX_DATES,
    MAX_MINUTES,
    MAX_PLACE,
    MAX_TITLE,
    MIN_DATES,
    rowProblem,
    type DatesProblem,
    type MeetingDraft,
  } from './poll-meeting'

  interface Props {
    draft: MeetingDraft
    /** The prefix of the ids of the dialog. */
    uid: string
    /** What is wrong with a field, once the person has tried to create the poll. */
    titleError: string | null
    datesProblem: DatesProblem | null
    minutesError: string | null
  }
  let { draft = $bindable(), uid, titleError, datesProblem, minutesError }: Props = $props()

  const DATES_TEXT = {
    missing: 'messaging.poll.meetingDatesMissing',
    unfit: 'messaging.poll.meetingDatesUnfit',
    repeated: 'messaging.poll.meetingDatesRepeated',
  } as const
  const datesError = $derived(datesProblem ? $t(DATES_TEXT[datesProblem]) : null)

  const times = $derived(draft.dates.map((date) => new Date(date).getTime()))
  const otherZone = $derived(differsFromGermanTime(times.filter((time) => !Number.isNaN(time))))

  // A row the message is about: it has that fault itself, or the date of another row.
  const wrong = (i: number) =>
    datesProblem === 'repeated'
      ? times.filter((time) => time === times[i]).length > 1
      : !!datesProblem && rowProblem(draft.dates[i] ?? '') === datesProblem

  // A button that goes must not take the focus with it: it would leave the dialog, and the Escape key too.
  async function focusDate(i: number) {
    await tick()
    document.getElementById(`${uid}-date-${i}`)?.focus()
  }
  function remove(i: number) {
    draft.dates.splice(i, 1)
    // the date that took its place, or the last one
    void focusDate(Math.min(i, draft.dates.length - 1))
  }
  function add() {
    draft.dates.push('')
    void focusDate(draft.dates.length - 1)
  }
</script>

<div class="poll-field">
  <Label for="{uid}-title">{$t('messaging.poll.meetingTitle')}</Label>
  <Input
    id="{uid}-title"
    value={draft.title}
    oninput={(e) => (draft.title = e.currentTarget.value)}
    maxlength={MAX_TITLE}
    autocomplete="off"
    aria-invalid={titleError ? 'true' : undefined}
    aria-describedby={titleError ? `${uid}-title-error` : undefined}
  />
  {#if titleError}<p class="poll-error" id="{uid}-title-error">{titleError}</p>{/if}
</div>

<fieldset class="poll-dates">
  <legend>{$t('messaging.poll.meetingDates')}</legend>
  {#each draft.dates as date, i (i)}
    <div class="poll-date">
      <Label for="{uid}-date-{i}">{$t('messaging.poll.meetingDate', { n: i + 1 })}</Label>
      <Input
        id="{uid}-date-{i}"
        type="datetime-local"
        value={date}
        oninput={(e) => (draft.dates[i] = e.currentTarget.value)}
        aria-invalid={wrong(i) ? 'true' : undefined}
        aria-describedby={wrong(i) ? `${uid}-dates-error` : undefined}
      />
      {#if draft.dates.length > MIN_DATES}
        <Button type="button" variant="ghost" size="sm" aria-label={$t('messaging.poll.meetingDateRemove', { n: i + 1 })} onclick={() => remove(i)}>
          {$t('messaging.poll.meetingRemove')}
        </Button>
      {/if}
    </div>
  {/each}
  {#if datesError}<p class="poll-error" id="{uid}-dates-error">{datesError}</p>{/if}
  {#if draft.dates.length < MAX_DATES}
    <!-- A box of its own: the button keeps its width in the grid. -->
    <div>
      <Button type="button" variant="outline" size="sm" onclick={add}>
        {$t('messaging.poll.meetingDateAdd')}
      </Button>
    </div>
  {/if}
  {#if otherZone}<p class="poll-hint">{$t('messaging.poll.meetingZone')}</p>{/if}
</fieldset>

<div class="poll-field">
  <Label for="{uid}-minutes">{$t('messaging.poll.meetingMinutes')}</Label>
  <Input
    id="{uid}-minutes"
    type="number"
    inputmode="numeric"
    min="1"
    max={MAX_MINUTES}
    step="1"
    value={draft.minutes}
    oninput={(e) => (draft.minutes = e.currentTarget.value)}
    aria-invalid={minutesError ? 'true' : undefined}
    aria-describedby={minutesError ? `${uid}-minutes-error` : undefined}
  />
  {#if minutesError}<p class="poll-error" id="{uid}-minutes-error">{minutesError}</p>{/if}
</div>

<div class="poll-field">
  <Label for="{uid}-place">{$t('messaging.poll.meetingPlace')}</Label>
  <Input id="{uid}-place" value={draft.place} oninput={(e) => (draft.place = e.currentTarget.value)} maxlength={MAX_PLACE} autocomplete="off" />
</div>

<style>
  /* A fieldset is otherwise as wide as its longest word. */
  .poll-dates {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .poll-dates legend {
    margin-bottom: 6px;
    padding: 0;
    font-size: 14px;
    font-weight: 500;
  }
  .poll-date {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
  }
  .poll-date :global(input) {
    flex: 1 1 12rem;
    width: auto;
  }
</style>
