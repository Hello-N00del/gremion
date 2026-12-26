<script lang="ts">
  // Creating a chat poll: the question, one answer per line, the three choices and an optional end, sent to the
  // create route of the room the dialog was opened for. The poll itself arrives through the stream of the page.
  // Where the room allows it, the winning date can be entered into the calendar: the form then holds dates in
  // place of answers and needs an end, and says what will happen before it is sent.
  import { tick, untrack } from 'svelte'
  import { t } from '$lib/i18n'
  import { Button } from '$lib/components/ui/button'
  import { Dialog, DialogFooter, DialogHeader, DialogTitle } from '$lib/components/ui/dialog'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'
  import { emptyMeeting, END_BEFORE_START_MS, endTooClose, meetingAction, meetingProblems, rowProblem } from './poll-meeting'
  import PollMeetingFields from './PollMeetingFields.svelte'

  interface Props {
    /** The room the poll is for; null while the dialog is closed. */
    roomId: string | null
    onClose: () => void
  }
  let { roomId, onClose }: Props = $props()

  const uid = $props.id()
  // The limits of the create route.
  const MAX_QUESTION = 300
  const MIN_ANSWERS = 2
  const MAX_ANSWERS = 20
  const MAX_ANSWER = 200
  // The dialog cannot be closed while the request runs, so the request gives up after this long.
  const SEND_LIMIT_MS = 30_000
  const MARGIN_MINUTES = END_BEFORE_START_MS / 60_000

  let question = $state('')
  let answerText = $state('')
  let several = $state(false)
  let hidden = $state(false)
  let showVoters = $state(false)
  // Day and time as the field holds them, in the viewer's own zone; empty for a poll without an end.
  let endText = $state('')
  // Why the end will not do: half filled, or refused by the server.
  let endProblem = $state<'incomplete' | 'refused' | 'close' | null>(null)
  // What happens with the result, and the date poll's own fields and presets. A plain poll keeps its own.
  let choice = $state<'nothing' | 'meeting'>('nothing')
  let meeting = $state(emptyMeeting())
  let dateSeveral = $state(true)
  let dateShowVoters = $state(true)
  // What the room allows, asked each time the dialog opens; null until it has answered.
  let target = $state.raw<{ possible: boolean; reason?: string; committee?: string } | 'failed' | null>(null)
  // The rules are said once the person has tried to create the poll, and follow what is typed from then on.
  let attempted = $state(false)
  let sending = $state(false)
  let failure = $state<string | null>(null)
  // The poll that is being sent, with the key it keeps while it is sent again unchanged: the server then makes it
  // once. Creating it and emptying the dialog end it.
  // `unanswered`: a try under this key got no clear answer, so the poll may stand in the room.
  let unsent: { content: string; sendId: string; unanswered?: boolean } | null = null

  let answers = $derived(answerText.split('\n').map((line) => line.trim()).filter(Boolean))
  let questionError = $derived(attempted && !question.trim() ? $t('messaging.poll.questionMissing') : null)
  let answersError = $derived(attempted ? answersRule(answers) : null)
  const dated = $derived(choice === 'meeting')
  let possible = $derived(target !== null && target !== 'failed' && target.possible)
  let problems = $derived(dated && attempted ? meetingProblems(meeting) : null)
  // A date poll cannot do without an end, and needs it early enough before its first date.
  let endError = $derived.by(() => {
    if (dated && attempted && (!endText || endProblem === 'incomplete')) return $t('messaging.poll.meetingEndMissing')
    if (endProblem === 'incomplete') return $t('messaging.poll.endIncomplete')
    if (endProblem === 'refused') return $t('messaging.poll.endInvalid')
    // Only a date that can be one: the fault of another is said at its row, not at the end.
    const dates = meeting.dates.filter((date) => rowProblem(date) === null)
    const close = endProblem === 'close' || (dated && attempted && endTooClose(new Date(endText).getTime(), dates))
    return close ? $t('messaging.poll.meetingEndClose', { n: MARGIN_MINUTES }) : null
  })

  function refusalText(refusal: unknown): string | null {
    switch (refusal) {
      case 'forbidden': return $t('messaging.poll.resultGuest')
      case 'no_committee': return $t('messaging.poll.resultNoCommittee')
      case 'not_member': return $t('messaging.poll.resultNotMember')
      case 'module_off': return $t('messaging.poll.resultModuleOff')
      default: return null
    }
  }
  // Why a date cannot be entered for this room, or that this is not known yet.
  let why = $derived.by(() => {
    if (target === null) return $t('messaging.poll.resultChecking')
    if (target === 'failed') return $t('messaging.poll.resultUncheckable')
    return target.possible ? null : (refusalText(target.reason) ?? $t('messaging.poll.resultUncheckable'))
  })
  let committee = $derived((target !== 'failed' && target?.committee) || $t('messaging.poll.meetingThisCommittee'))

  function answersRule(list: string[]): string | null {
    if (list.length < MIN_ANSWERS) return $t('messaging.poll.answersTooFew')
    if (list.length > MAX_ANSWERS) return $t('messaging.poll.answersTooMany', { n: list.length })
    const long = list.findIndex((answer) => answer.length > MAX_ANSWER)
    if (long >= 0) return $t('messaging.poll.answerTooLong', { n: long + 1 })
    const repeated = [...new Set(list.filter((answer, i) => list.indexOf(answer) !== i))]
    return repeated.length > 0 ? $t('messaging.poll.answersRepeated', { answers: repeated.join(', ') }) : null
  }

  function empty() {
    question = ''
    answerText = ''
    several = false
    hidden = false
    showVoters = false
    endText = ''
    choice = 'nothing'
    meeting = emptyMeeting()
    dateSeveral = true
    dateShowVoters = true
    unsent = null
  }

  function choose(next: 'nothing' | 'meeting') {
    choice = next
    attempted = false
    failure = null
    endProblem = null
  }

  // What was typed and not sent stays for the room it was typed for; another room starts empty.
  let typedFor: string | null = null
  $effect.pre(() => {
    const room = roomId
    if (room === null) return
    untrack(() => {
      if (room !== typedFor) empty()
      typedFor = room
      attempted = false
      failure = null
      endProblem = null
    })
  })

  $effect(() => {
    const room = roomId
    if (room === null) return
    // An answer that arrives after the dialog was closed or opened for another room is not used.
    let stale = false
    target = null
    void (async () => {
      try {
        const res = await fetch(`/api/messages/rooms/${encodeURIComponent(room)}/polls/targets`)
        const body = await res.json().catch(() => null)
        if (!res.ok || !body?.data?.meeting) throw new Error(`status ${res.status}`)
        if (!stale) target = body.data.meeting
      } catch (err) {
        console.error('[messages] asking what a poll may do failed', { roomId: room, error: reason(err) })
        if (!stale) target = 'failed'
      }
    })()
    return () => {
      stale = true
    }
  })

  // While the request runs the dialog stays, so that its outcome is seen.
  function close() {
    if (!sending) onClose()
  }

  function failureText(code: unknown): string {
    switch (code) {
      case 'rate_limited': return $t('messaging.poll.errorRateLimited')
      case 'forbidden': return $t('messaging.poll.errorForbidden')
      case 'invalid_request': return dated ? $t('messaging.poll.errorDatesInvalid') : $t('messaging.poll.errorCreateInvalid')
      case 'unavailable': return $t('messaging.poll.errorUnavailable')
      default: return refusalText(code) ?? $t('messaging.poll.errorFailed')
    }
  }

  const reason = (err: unknown) => (err instanceof Error ? err.message : String(err))

  // The line of a failure can stand below what a low screen shows of the dialog.
  const reveal = (line: Element) => line.scrollIntoView?.({ block: 'nearest' })

  const endField = () => document.getElementById(`${uid}-end`) as HTMLInputElement | null

  async function create(event: SubmitEvent) {
    event.preventDefault()
    const form = event.currentTarget as HTMLFormElement
    const room = roomId
    // Set before the first wait, so that a second click or Enter sends nothing.
    if (sending || room === null) return
    attempted = true
    failure = null
    // A half filled field has an empty value, so without this the poll would go out without an end.
    endProblem = endField()?.validity.badInput ? 'incomplete' : null
    const unfit = dated ? problems && (problems.title || problems.dates || problems.minutes) : answersError
    if (questionError || unfit || endError) {
      await tick()
      // The fields stand in the order they are checked in.
      form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
      return
    }
    // The field's time is read as the viewer's own; the server decides whether it will do.
    const endsAt = endText ? new Date(endText).getTime() : undefined
    const poll = dated
      ? { question: question.trim(), action: meetingAction(meeting), several: dateSeveral, hidden, showVoters: dateShowVoters, endsAt }
      : { question: question.trim(), answers, several, hidden, showVoters, endsAt }
    const content = JSON.stringify(poll)
    const firstTry = unsent?.content !== content
    if (firstTry) unsent = { content, sendId: crypto.randomUUID() }
    const attempt = unsent!
    sending = true
    const limit = new AbortController()
    const timer = setTimeout(() => limit.abort(), SEND_LIMIT_MS)
    try {
      const res = await fetch(`/api/messages/rooms/${encodeURIComponent(room)}/polls`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...poll, sendId: attempt.sendId, firstTry }),
        signal: limit.signal
      })
      const body = await res.json().catch(() => null)
      if (!res.ok || !body?.success) {
        console.error('[messages] creating a poll failed', { roomId: room, status: res.status, error: body?.error })
        // The poll is deleted (of an earlier try) or was taken back (of this one): nothing stands, and the next try is a
        // new poll with a new send id.
        if (body?.error === 'poll_deleted' || body?.error === 'poll_taken_back') {
          unsent = null
          failure = body.error === 'poll_deleted' ? $t('messaging.poll.errorDeleted') : $t('messaging.poll.errorTakenBack')
          return
        }
        // Only a clear refusal says that there is no poll, and only of the try it answers. The chat may have taken it
        // before a server error. 'unavailable' is answered before anything is sent.
        const clear = (res.status >= 400 && res.status < 500) || body?.error === 'unavailable'
        if (!clear) attempt.unanswered = true
        const earlier = attempt.unanswered ? $t('messaging.poll.errorEarlierUnclear') : null
        if (body?.error === 'invalid_end' || body?.error === 'end_too_close') {
          endProblem = body.error === 'invalid_end' ? 'refused' : 'close'
          failure = earlier
          await tick()
          endField()?.focus()
          return
        }
        // The poll may stand without its entry: the same send id, sent again unchanged, completes it.
        if (body?.error === 'action_failed') failure = $t('messaging.poll.errorActionFailed')
        else failure = clear ? [failureText(body?.error), earlier].filter(Boolean).join(' ') : $t('messaging.poll.errorUnclear')
        return
      }
      empty()
      onClose()
    } catch (err) {
      console.error('[messages] creating a poll threw', { roomId: room, error: reason(err) })
      // No answer says nothing about the poll: it may exist.
      attempt.unanswered = true
      failure = $t('messaging.poll.errorUnclear')
    } finally {
      clearTimeout(timer)
      sending = false
    }
  }
</script>

<Dialog open={roomId !== null} onClose={close}>
  <DialogHeader>
    <DialogTitle>{$t('messaging.poll.createTitle')}</DialogTitle>
  </DialogHeader>
  <form class="poll-form" novalidate onsubmit={create}>
    <div class="poll-field">
      <Label for="{uid}-question">{$t('messaging.poll.question')}</Label>
      <Input
        id="{uid}-question"
        bind:value={question}
        maxlength={MAX_QUESTION}
        autocomplete="off"
        aria-invalid={questionError ? 'true' : undefined}
        aria-describedby={questionError ? `${uid}-question-error` : undefined}
      />
      {#if questionError}<p class="poll-error" id="{uid}-question-error">{questionError}</p>{/if}
    </div>

    <fieldset class="poll-result">
      <legend>{$t('messaging.poll.result')}</legend>
      <label class="poll-check">
        <input type="radio" name="{uid}-result" checked={!dated} onchange={() => choose('nothing')} aria-label={$t('messaging.poll.resultNothing')} />
        <span>{$t('messaging.poll.resultNothing')}</span>
      </label>
      <!-- A choice already made stays usable: the server checks it again when the poll is sent. -->
      <label class="poll-check">
        <input
          type="radio"
          name="{uid}-result"
          checked={dated}
          disabled={!possible && !dated}
          onchange={() => choose('meeting')}
          aria-label={$t('messaging.poll.resultMeeting')}
          aria-describedby={why ? `${uid}-why` : undefined}
        />
        <span>{$t('messaging.poll.resultMeeting')}</span>
      </label>
      {#if why}<p class="poll-hint poll-under" id="{uid}-why">{why}</p>{/if}
    </fieldset>

    {#if dated}
      <PollMeetingFields
        bind:draft={meeting}
        {uid}
        titleError={problems?.title ? $t('messaging.poll.meetingTitleMissing') : null}
        datesProblem={problems?.dates ?? null}
        minutesError={problems?.minutes ? $t('messaging.poll.meetingMinutesWrong') : null}
      />
    {:else}
      <div class="poll-field">
        <Label for="{uid}-answers">{$t('messaging.poll.answers')}</Label>
        <textarea
          id="{uid}-answers"
          class="border-input bg-paper focus-visible:ring-accent rounded-md border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:outline-hidden"
          rows="5"
          bind:value={answerText}
          aria-invalid={answersError ? 'true' : undefined}
          aria-describedby={answersError ? `${uid}-answers-hint ${uid}-answers-error` : `${uid}-answers-hint`}
        ></textarea>
        <p class="poll-hint" id="{uid}-answers-hint">{$t('messaging.poll.answersHint')}</p>
        {#if answersError}<p class="poll-error" id="{uid}-answers-error">{answersError}</p>{/if}
      </div>
    {/if}

    <div class="poll-field">
      <Label for="{uid}-end">{dated ? $t('messaging.poll.meetingEnd') : $t('messaging.poll.endDate')}</Label>
      <Input
        id="{uid}-end"
        type="datetime-local"
        bind:value={endText}
        oninput={() => (endProblem = null)}
        aria-invalid={endError ? 'true' : undefined}
        aria-describedby={endError ? `${uid}-end-hint ${uid}-end-error` : `${uid}-end-hint`}
      />
      <p class="poll-hint" id="{uid}-end-hint">
        {dated
          ? `${$t('messaging.poll.meetingEndHint')} ${$t('messaging.poll.meetingEndClose', { n: MARGIN_MINUTES })}`
          : $t('messaging.poll.endDateHint')}
      </p>
      {#if endError}<p class="poll-error" id="{uid}-end-error" {@attach reveal}>{endError}</p>{/if}
    </div>

    <div>
      <label class="poll-check">
        <input
          type="checkbox"
          bind:checked={() => (dated ? dateSeveral : several), (on) => (dated ? (dateSeveral = on) : (several = on))}
          aria-label={$t('messaging.poll.several')}
        />
        <span>{$t('messaging.poll.several')}</span>
      </label>
      <label class="poll-check">
        <input type="checkbox" bind:checked={hidden} aria-label={$t('messaging.poll.hiddenResult')} aria-describedby="{uid}-hidden-hint" />
        <span>{$t('messaging.poll.hiddenResult')}</span>
      </label>
      <p class="poll-hint poll-under" id="{uid}-hidden-hint">{$t('messaging.poll.hiddenResultHint')}</p>
      <label class="poll-check">
        <input
          type="checkbox"
          bind:checked={() => (dated ? dateShowVoters : showVoters), (on) => (dated ? (dateShowVoters = on) : (showVoters = on))}
          aria-label={$t('messaging.poll.showVoters')}
          aria-describedby="{uid}-voters-hint"
        />
        <span>{$t('messaging.poll.showVoters')}</span>
      </label>
      <p class="poll-hint poll-under" id="{uid}-voters-hint">{$t('messaging.poll.showVotersHint')}</p>
    </div>

    <p class="poll-hint">{$t('messaging.poll.notBinding')}</p>
    {#if dated}
      <div class="poll-will" id="{uid}-will">
        <p>{$t('messaging.poll.meetingWhat', { committee })}</p>
        <p>{$t('messaging.poll.meetingWhoSees')}</p>
        <p>{$t('messaging.poll.meetingNoConfirm')}</p>
      </div>
    {/if}
    {#if failure}<p class="poll-error" role="alert" id="{uid}-failure" {@attach reveal}>{failure}</p>{/if}

    <DialogFooter class="gap-2">
      <Button type="button" variant="outline" aria-disabled={sending} onclick={close}>
        {$t('members.new.cancel')}
      </Button>
      <!-- aria-disabled, not disabled: the focus stays on the button while the request runs. -->
      <Button
        type="submit"
        aria-disabled={sending}
        aria-describedby={[dated && `${uid}-will`, failure && `${uid}-failure`].filter(Boolean).join(' ') || undefined}
      >
        {$t('messaging.poll.create')}
      </Button>
    </DialogFooter>
  </form>
</Dialog>

<style>
  .poll-form {
    display: grid;
    /* The column may get narrower than its longest word. */
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
    overflow-wrap: anywhere;
  }
  /* :global: the fields of a date poll are a component of their own. */
  .poll-form :global(.poll-field) {
    display: grid;
    gap: 6px;
  }
  .poll-result {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .poll-result legend {
    padding: 0;
    font-size: 14px;
    font-weight: 500;
  }
  .poll-check input:disabled + span {
    color: var(--ink-muted);
  }
  .poll-will {
    display: grid;
    gap: 6px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    font-size: 12.5px;
    line-height: 1.5;
  }
  .poll-will p {
    margin: 0;
  }
  /* Styles here and not utility classes: a build may not scan module files for those. */
  .poll-form :global(button) {
    min-height: var(--touch-target-min);
  }
  .poll-form :global(button[aria-disabled='true']) {
    opacity: 0.5;
    cursor: progress;
  }
  textarea {
    width: 100%;
    color: var(--ink);
    resize: vertical;
  }
  .poll-check {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: var(--touch-target-min);
    font-size: 13.5px;
    cursor: pointer;
  }
  .poll-check input {
    flex-shrink: 0;
    width: 18px;
    height: 18px;
    margin: 0;
    accent-color: var(--accent);
  }
  .poll-check input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  /* Native controls are light unless told otherwise. */
  :global(.dark) .poll-check input,
  :global(.dark) .poll-form :global(input[type='datetime-local']) {
    color-scheme: dark;
  }
  .poll-form :global(input[type='datetime-local']) {
    min-height: var(--touch-target-min);
  }
  .poll-form :global(.poll-hint) {
    margin: 0;
    color: var(--ink-muted);
    font-size: 12px;
    line-height: 1.5;
  }
  /* Under the text of its checkbox, not under the box. */
  .poll-under {
    padding-left: 28px;
  }
  .poll-form :global(.poll-error) {
    margin: 0;
    color: var(--rust-ink, var(--rust));
    font-size: 12.5px;
    line-height: 1.5;
  }
</style>
