<script lang="ts">
  // Creating a chat poll: the question, one answer per line, the three choices and an optional end, sent to the
  // create route of the room the dialog was opened for. The poll itself arrives through the stream of the page.
  import { tick, untrack } from 'svelte'
  import { t } from '$lib/i18n'
  import { Button } from '$lib/components/ui/button'
  import { Dialog, DialogFooter, DialogHeader, DialogTitle } from '$lib/components/ui/dialog'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'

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

  let question = $state('')
  let answerText = $state('')
  let several = $state(false)
  let hidden = $state(false)
  let showVoters = $state(false)
  // Day and time as the field holds them, in the viewer's own zone; empty for a poll without an end.
  let endText = $state('')
  // Why the end will not do: half filled, or refused by the server.
  let endProblem = $state<'incomplete' | 'refused' | null>(null)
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
  let endError = $derived(
    endProblem === 'incomplete' ? $t('messaging.poll.endIncomplete') : endProblem === 'refused' ? $t('messaging.poll.endInvalid') : null
  )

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
    unsent = null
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

  // While the request runs the dialog stays, so that its outcome is seen.
  function close() {
    if (!sending) onClose()
  }

  function failureText(code: unknown): string {
    switch (code) {
      case 'rate_limited': return $t('messaging.poll.errorRateLimited')
      case 'forbidden': return $t('messaging.poll.errorForbidden')
      case 'invalid_request': return $t('messaging.poll.errorCreateInvalid')
      default: return $t('messaging.poll.errorFailed')
    }
  }

  const reason = (err: unknown) => (err instanceof Error ? err.message : String(err))

  // The line of a failure can stand below what a low screen shows of the dialog.
  const reveal = (line: Element) => line.scrollIntoView?.({ block: 'nearest' })

  const endField = () => document.getElementById(`${uid}-end`) as HTMLInputElement | null

  async function create(event: SubmitEvent) {
    event.preventDefault()
    const room = roomId
    // Set before the first wait, so that a second click or Enter sends nothing.
    if (sending || room === null) return
    attempted = true
    failure = null
    // A half filled field has an empty value, so without this the poll would go out without an end.
    endProblem = endField()?.validity.badInput ? 'incomplete' : null
    if (questionError || answersError || endProblem) {
      const field = questionError ? 'question' : answersError ? 'answers' : 'end'
      await tick()
      document.getElementById(`${uid}-${field}`)?.focus()
      return
    }
    // The field's time is read as the viewer's own; the server decides whether it will do.
    const poll = { question: question.trim(), answers, several, hidden, showVoters, endsAt: endText ? new Date(endText).getTime() : undefined }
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
        // Only a clear refusal says that there is no poll, and only of the try it answers. The chat may have taken it
        // before a server error.
        const clear = res.status >= 400 && res.status < 500
        if (!clear) attempt.unanswered = true
        const earlier = attempt.unanswered ? $t('messaging.poll.errorEarlierUnclear') : null
        if (body?.error === 'invalid_end') {
          endProblem = 'refused'
          failure = earlier
          await tick()
          endField()?.focus()
          return
        }
        failure = clear ? [failureText(body?.error), earlier].filter(Boolean).join(' ') : $t('messaging.poll.errorUnclear')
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

    <div class="poll-field">
      <Label for="{uid}-end">{$t('messaging.poll.endDate')}</Label>
      <Input
        id="{uid}-end"
        type="datetime-local"
        bind:value={endText}
        oninput={() => (endProblem = null)}
        aria-invalid={endError ? 'true' : undefined}
        aria-describedby={endError ? `${uid}-end-hint ${uid}-end-error` : `${uid}-end-hint`}
      />
      <p class="poll-hint" id="{uid}-end-hint">{$t('messaging.poll.endDateHint')}</p>
      {#if endError}<p class="poll-error" id="{uid}-end-error" {@attach reveal}>{endError}</p>{/if}
    </div>

    <div>
      <label class="poll-check">
        <input type="checkbox" bind:checked={several} aria-label={$t('messaging.poll.several')} />
        <span>{$t('messaging.poll.several')}</span>
      </label>
      <label class="poll-check">
        <input type="checkbox" bind:checked={hidden} aria-label={$t('messaging.poll.hiddenResult')} aria-describedby="{uid}-hidden-hint" />
        <span>{$t('messaging.poll.hiddenResult')}</span>
      </label>
      <p class="poll-hint poll-under" id="{uid}-hidden-hint">{$t('messaging.poll.hiddenResultHint')}</p>
      <label class="poll-check">
        <input type="checkbox" bind:checked={showVoters} aria-label={$t('messaging.poll.showVoters')} aria-describedby="{uid}-voters-hint" />
        <span>{$t('messaging.poll.showVoters')}</span>
      </label>
      <p class="poll-hint poll-under" id="{uid}-voters-hint">{$t('messaging.poll.showVotersHint')}</p>
    </div>

    <p class="poll-hint">{$t('messaging.poll.notBinding')}</p>
    {#if failure}<p class="poll-error" role="alert" id="{uid}-failure" {@attach reveal}>{failure}</p>{/if}

    <DialogFooter class="gap-2">
      <Button type="button" variant="outline" aria-disabled={sending} onclick={close}>
        {$t('members.new.cancel')}
      </Button>
      <!-- aria-disabled, not disabled: the focus stays on the button while the request runs. -->
      <Button
        type="submit"
        aria-disabled={sending}
        aria-describedby={failure ? `${uid}-failure` : undefined}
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
  .poll-field {
    display: grid;
    gap: 6px;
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
  .poll-hint {
    margin: 0;
    color: var(--ink-muted);
    font-size: 12px;
    line-height: 1.5;
  }
  /* Under the text of its checkbox, not under the box. */
  .poll-under {
    padding-left: 28px;
  }
  .poll-error {
    margin: 0;
    color: var(--rust-ink, var(--rust));
    font-size: 12.5px;
    line-height: 1.5;
  }
</style>
