<script lang="ts">
  // One chat poll in the conversation: the question and its answers from the message, the result from the
  // result route, and the own vote. Which counts and names there are is decided by the server, and so is what a
  // date poll has still to do or has done with its result.
  import { onDestroy, onMount, tick, untrack } from 'svelte'
  import { toast } from 'svelte-sonner'
  import { page } from '$app/state'
  import { t } from '$lib/i18n'
  import { currentIntlTag } from '$lib/i18n/format'
  import { Button } from '$lib/components/ui/button'
  import { differsFromGermanTime } from './poll-meeting'
  import type { NavItem } from '$lib/components/layout/nav-schema'
  import type { PollInfo } from '$lib/server/messages/polls/poll-events'
  import type { PollResult } from '$lib/server/messages/polls/poll-tally'

  interface Props {
    roomId: string
    eventId: string
    poll: PollInfo
    /** The room is archived. */
    readonly: boolean
    /** Changes when there may be a new vote or an end. */
    refresh: number
  }
  let { roomId, eventId, poll, readonly, refresh }: Props = $props()

  const uid = $props.id()
  // Changes that come close together make one request, after a wait with a random part, so that everybody in
  // a room does not ask at the same moment.
  const WAIT_MIN_MS = 1500
  const WAIT_SPREAD_MS = 1000
  // The longest single wait for the end of a poll. A browser cannot set a timer of more than about 24 days,
  // and a computer that slept notices the end within this.
  const END_STEP_MS = 60_000
  // How often the card of an ended date poll asks for what happened, a minute apart. The job looks within two
  // minutes of the end; a later entry shows when the conversation is opened again.
  const ASK_AFTER_END = 10

  let result = $state.raw<PollResult | null>(null)
  // Whether the room was archived when the result on screen was asked for.
  let resultReadonly = $state(false)
  let failed = $state(false)
  // A choice made on the card and not sent; null shows the counted vote.
  let draft = $state.raw<string[] | null>(null)
  // Counts the choices made on the card.
  let choices = 0
  let sending = $state(false)
  let confirming = $state(false)
  // The question before the end opens above or below the buttons; "Cancel" keeps the width of "End poll".
  let above = $state(true)
  let endWidth = $state(0)
  // Empty room in pixels that keeps the buttons where they are: at the end of the card, where the line about a
  // failed load was, and above the buttons, for lines that went.
  let room = $state(0)
  let lift = $state(0)
  let card = $state<HTMLElement | null>(null)
  let actions = $state<HTMLElement | null>(null)
  let notice = $state<HTMLElement | null>(null)
  let question = $state<HTMLElement | null>(null)

  // Requests are numbered: an answer is used only when no later one was used before it.
  let issued = 0
  let applied = 0
  let loading = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let gone = false

  const single = $derived(poll.maxSelections === 1)
  const mine = $derived(result?.mine ?? [])
  const selected = $derived(draft ?? mine)
  const open = $derived(!readonly && !result?.ended)
  const controls = $derived(open && result !== null)
  // In an archived room every count is visible. One that is still hidden means the archive could not be read.
  const stillHidden = $derived(readonly && resultReadonly && result?.hidden === true)

  const path = () => `/api/messages/rooms/${encodeURIComponent(roomId)}/polls/${encodeURIComponent(eventId)}`
  const sameChoice = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id))
  const reason = (err: unknown) => (err instanceof Error ? err.message : String(err))
  // Something is chosen that is not the counted vote.
  const unsent = $derived(selected.length > 0 && !sameChoice(selected, mine))

  // The navigation holds the pages this person may open.
  const offers = (items: NavItem[], href: string): boolean =>
    items.some((item) => (item.kind === 'item' ? item.href === href : offers(item.children, href)))
  const calendarOpen = $derived(offers((page.data as { nav?: NavItem[] } | undefined)?.nav ?? [], '/calendar'))
  const action = $derived(result?.action?.kind === 'meeting' ? result.action : null)
  // The answers of a date poll are German time, the end below them is the viewer's own.
  const germanTime = $derived(!!action && differsFromGermanTime([]))
  // The one line about it. It names no person.
  const actionLine = $derived.by(() => {
    if (!action) return null
    const { outcome, title } = action
    if (!outcome) {
      if (readonly) return $t('messaging.poll.actionArchived')
      if (result?.ended) return title ? $t('messaging.poll.actionDoing', { title }) : $t('messaging.poll.actionCounting')
      return title ? $t('messaging.poll.actionWill', { title }) : $t('messaging.poll.actionUnknown')
    }
    const when = poll.answers.find((answer) => answer.id === action.answerId)?.text
    const nothing = $t('messaging.poll.actionNothing')
    // The winning answer is kept before anything is written: only without one is it sure that nothing was entered.
    const decided = action.answerId !== undefined
    const chosen = when ? $t('messaging.poll.actionChosen', { when }) : null
    const look = $t('messaging.poll.actionLook')
    const all = (...parts: (string | null)[]) => parts.filter(Boolean).join(' ')
    switch (outcome) {
      case 'entered': return when ? $t('messaging.poll.actionEntered', { when }) : $t('messaging.poll.actionEnteredNoDate')
      case 'too_few': return `${$t('messaging.poll.actionTooFew')} ${nothing}`
      case 'room_gone': return all($t('messaging.poll.actionRoomGone'), ...(decided ? [chosen, look] : [nothing]))
      case 'no_result': return `${$t('messaging.poll.actionNoResult')} ${nothing}`
      case 'past': return when ? `${$t('messaging.poll.actionPast', { when })} ${nothing}` : nothing
      case 'module_off': return all(chosen, $t('messaging.poll.actionModuleOff'))
      case 'failed': return when ? $t('messaging.poll.actionFailed', { when }) : look
      case 'not_entered': return when ? $t('messaging.poll.actionNotEntered', { when }) : nothing
      default: return decided ? all(chosen, look) : nothing
    }
  })
  const actionLink = $derived(action?.outcome === 'entered' && action.day && calendarOpen ? `/calendar?date=${encodeURIComponent(action.day)}` : null)
  // The job enters the date a little after the end, and nothing in the conversation says when.
  const stillToCome = $derived(!readonly && !!result?.ended && !!action && !action.outcome)

  /** The element that scrolls the card. */
  function scroller(): Element {
    let el = card?.parentElement ?? null
    while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement
    return el ?? document.documentElement
  }

  /** Whether the buttons and all of the card below them are off the screen. */
  function scrolledAway(row: Element): boolean {
    const { top, bottom } = scroller().getBoundingClientRect()
    return (
      row.getBoundingClientRect().top > Math.min(bottom, window.innerHeight) ||
      (card?.getBoundingClientRect().bottom ?? 0) < Math.max(top, 0)
    )
  }

  // Shows a result. When the control that had the focus is gone with it, the card takes the focus. After a
  // press the buttons stay where they are on the screen, so that a second click does not meet another one:
  // the line about a failed load leaves its room, and lines that come or go above are scrolled away, or
  // leave their room where nothing scrolls. The next result that comes by itself takes the room back.
  // Nothing is held for a card without buttons, or for a person who has scrolled on meanwhile.
  async function show(next: PollResult, askedReadonly: boolean, pressed: boolean) {
    const hadFocus = card?.contains(document.activeElement) ?? false
    const row = pressed && actions && !scrolledAway(actions) ? actions : null
    const rowTop = row?.getBoundingClientRect().top ?? 0
    if (!pressed) lift = 0
    if (!pressed || !result) room = 0
    else if (notice && row) room += notice.offsetHeight
    result = next
    resultReadonly = askedReadonly
    failed = false
    if (draft && sameChoice(draft, next.mine)) draft = null
    if (!next.canEnd) confirming = false
    await tick()
    if (row?.isConnected) {
      const moved = row.getBoundingClientRect().top - rowTop
      if (moved > 0 && lift) {
        lift = Math.max(0, lift - moved)
        await tick()
      }
      scroller().scrollTop += row.getBoundingClientRect().top - rowTop
      lift += Math.max(0, rowTop - row.getBoundingClientRect().top)
    }
    if (hadFocus && !card?.contains(document.activeElement)) card?.focus({ preventScroll: true })
  }

  async function load(pressed = false): Promise<boolean> {
    if (gone) return false
    const request = ++issued
    const askedReadonly = readonly
    loading++
    try {
      const res = await fetch(path())
      const data = res.ok ? (await res.json())?.data : null
      if (!data) throw new Error(`status ${res.status}`)
      if (gone || request < applied) return false
      applied = request
      await show(data, askedReadonly, pressed)
      return true
    } catch (err) {
      if (gone || request < applied) return false
      applied = request
      console.error('[messages] loading a poll failed', { roomId, error: reason(err) })
      failed = true
      return false
    } finally {
      loading--
    }
  }

  function loadLater() {
    if (gone || timer !== null) return
    timer = setTimeout(() => {
      timer = null
      void load()
    }, WAIT_MIN_MS + Math.random() * WAIT_SPREAD_MS)
  }

  function failureText(code: unknown): string {
    switch (code) {
      case 'poll_ended': return $t('messaging.poll.errorEnded')
      case 'rate_limited': return $t('messaging.poll.errorRateLimited')
      case 'forbidden': return $t('messaging.poll.errorForbidden')
      case 'not_found': return $t('messaging.poll.errorNotFound')
      case 'chat_unavailable': return $t('messaging.poll.errorChatUnavailable')
      case 'invalid_request': return $t('messaging.poll.errorInvalid')
      default: return $t('messaging.poll.errorFailed')
    }
  }

  // A vote or an end. True when it was sent and the card shows the poll as it now stands.
  async function write(target: string, init: RequestInit): Promise<boolean> {
    try {
      const res = await fetch(target, init)
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        console.error('[messages] writing to a poll failed', { roomId, status: res.status, error: body?.error })
        toast.error(failureText(body?.error))
        if (body?.error === 'poll_ended') void load()
        return false
      }
      // Sent, but the poll could not be read back: ask for it.
      if (!body?.data) return await load(true)
      // Whatever was asked before this answer is older than it. What such a request was made for is asked again.
      const overtaken = loading > 0
      applied = ++issued
      await show(body.data, readonly, true)
      if (overtaken) loadLater()
      return true
    } catch (err) {
      console.error('[messages] writing to a poll threw', { roomId, error: reason(err) })
      toast.error(failureText(undefined))
      return false
    }
  }

  async function vote(answers: string[]) {
    if (sending) return
    sending = true
    const before = choices
    const sent = await write(`${path()}/vote`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers })
    })
    // A withdrawn vote leaves nothing chosen; a choice made while the request ran stays.
    if (sent && (answers.length === 0 ? choices === before : draft && sameChoice(draft, answers))) draft = null
    sending = false
  }

  async function end() {
    if (sending) return
    sending = true
    if (await write(`${path()}/end`, { method: 'POST' })) confirming = false
    sending = false
  }

  // The question opens beside the buttons, over the card, on the side that shows more of the conversation, so
  // nothing scrolls and nothing moves. Only where the view is too low for it on both sides it is scrolled in,
  // on the side where the button that ends the poll does not come to lie where "End poll" was pressed.
  async function toggleEnd(button: HTMLElement) {
    if (!actions) return
    const box = scroller()
    const { top, bottom } = box.getBoundingClientRect()
    const viewTop = Math.max(top, 0)
    const viewBottom = Math.min(bottom, window.innerHeight)
    const row = actions.getBoundingClientRect()
    if (confirming) {
      confirming = false
      await tick()
      // At the end of a conversation there can be less below the card now; the buttons stay all the same.
      const moved = (actions?.getBoundingClientRect().top ?? row.top) - row.top
      if (moved > 0) {
        room += moved
        await tick()
        box.scrollTop += moved
      }
      return
    }
    const pressed = button.getBoundingClientRect()
    above = row.top - viewTop >= viewBottom - row.bottom
    endWidth = pressed.width
    confirming = true
    await tick()
    let panel = question?.getBoundingClientRect()
    const endTop = question?.querySelector('button')?.getBoundingClientRect().top
    if (!panel || endTop === undefined || (panel.top >= viewTop && panel.bottom <= viewBottom)) return
    above = pressed.bottom > viewBottom - (panel.bottom - endTop)
    await tick()
    panel = question?.getBoundingClientRect() ?? panel
    box.scrollTop += above ? Math.min(0, panel.top - viewTop) : Math.max(0, panel.bottom - viewBottom)
  }

  function choose(id: string, on: boolean) {
    const next = single ? [id] : on ? [...selected, id] : selected.filter((other) => other !== id)
    choices++
    // While a request runs the counted vote is about to change, so the choice is kept as it was made.
    draft = !sending && sameChoice(next, mine) ? null : next
  }

  const inPollOrder = (ids: string[]) => poll.answers.map((answer) => answer.id).filter((id) => ids.includes(id))

  const votes = (n: number) => (n === 1 ? $t('messaging.poll.voteCountOne', { n }) : $t('messaging.poll.voteCountMany', { n }))
  const voters = (n: number) => (n === 1 ? $t('messaging.poll.voterCountOne', { n }) : $t('messaging.poll.voterCountMany', { n }))

  // What one answer shows of the result: the count, its share of the voters and, for a poll with names, who
  // chose it. Nothing of it while the result is hidden.
  function shown(id: string): { count: string; share: number; names: string } {
    const counted = result && !result.hidden ? result.answers.find((answer) => answer.id === id) : undefined
    if (!result || !counted || counted.votes === null) return { count: '', share: 0, names: '' }
    const names = poll.showVoters ? [...(counted.names ?? [])] : []
    const unnamed = poll.showVoters ? (counted.unnamed ?? 0) : 0
    if (unnamed === 1) names.push($t('messaging.poll.unnamedOne'))
    if (unnamed > 1) names.push($t('messaging.poll.unnamedMany', { n: unnamed }))
    return {
      count: votes(counted.votes),
      share: result.voters > 0 ? (counted.votes / result.voters) * 100 : 0,
      names: names.join(', ')
    }
  }

  // A day and time in the viewer's own zone.
  const moment = (ms: number) =>
    new Date(ms).toLocaleString(currentIntlTag(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

  // A poll with an end date is asked for again when the time the server named has passed. The clock of the
  // browser only measures that span; it never says whether the poll is over. A request that fails then is
  // made once more, because nothing else would ask.
  $effect(() => {
    const left = result?.endsIn
    if (left === undefined) return
    const due = Date.now() + left + WAIT_MIN_MS + Math.random() * WAIT_SPREAD_MS
    let wait: ReturnType<typeof setTimeout>
    const step = () => {
      const rest = due - Date.now()
      if (rest > 0) wait = setTimeout(step, Math.min(rest, END_STEP_MS))
      else void load().then((shown) => { if (!shown && failed) loadLater() })
    }
    step()
    return () => clearTimeout(wait)
  })

  $effect(() => {
    if (!stillToCome) return
    let asked = 0
    const wait = setInterval(() => {
      if (++asked === ASK_AFTER_END) clearInterval(wait)
      void load()
    }, END_STEP_MS)
    return () => clearInterval(wait)
  })

  // The first values are asked for when the card appears; only later changes count.
  let seenRefresh = untrack(() => refresh)
  let seenReadonly = untrack(() => readonly)
  $effect(() => {
    if (refresh === seenRefresh) return
    seenRefresh = refresh
    untrack(loadLater)
  })
  $effect(() => {
    if (readonly === seenReadonly) return
    seenReadonly = readonly
    untrack(() => void load())
  })

  onMount(() => void load())
  onDestroy(() => {
    gone = true
    if (timer !== null) clearTimeout(timer)
  })
</script>

{#snippet loadFailed()}
  <div class="poll-actions" role="status" bind:this={notice}>
    <p class="poll-note">{$t('messaging.poll.loadFailed')}</p>
    <Button variant="outline" size="sm" onclick={() => void load(true)}>{$t('error.action.retry')}</Button>
  </div>
{/snippet}

<div class="poll" bind:this={card} tabindex="-1">
  <!-- Without a result at the top: when it goes, only the question and the answers move to where "Try again"
       was. With a result it stands at the end, below everything that can be pressed. -->
  {#if failed && !result}{@render loadFailed()}{/if}
  <!-- inert: while the question about the end is open it may cover answers, and no vote is taken. -->
  <fieldset
    inert={controls && confirming}
    aria-describedby={[poll.showVoters && `${uid}-with-names`, germanTime && `${uid}-zone`, actionLine && `${uid}-action`].filter(Boolean).join(' ') || undefined}
  >
    <legend>{poll.question}</legend>
    {#if poll.showVoters}
      <p class="poll-note" id="{uid}-with-names">
        {poll.hidden ? $t('messaging.poll.namesShownWithResult') : $t('messaging.poll.namesShown')}
      </p>
    {/if}
    {#if germanTime}
      <p class="poll-note" id="{uid}-zone">{$t('messaging.poll.actionZone')}</p>
    {/if}
    <ul>
      {#each poll.answers as answer, i (answer.id)}
        {@const view = shown(answer.id)}
        <!-- The ids are made from the position: an answer id of another client may hold anything. -->
        {@const describedBy = [view.count && `${uid}-count-${i}`, view.names && `${uid}-names-${i}`].filter(Boolean).join(' ')}
        <li class="poll-answer">
          <div class="poll-row">
            {#if controls}
              <label class="poll-choice">
                <input
                  type={single ? 'radio' : 'checkbox'}
                  name="{uid}-choice"
                  checked={selected.includes(answer.id)}
                  disabled={!single && !selected.includes(answer.id) && selected.length >= poll.maxSelections}
                  aria-describedby={describedBy || undefined}
                  onchange={(e) => choose(answer.id, e.currentTarget.checked)}
                />
                <span class="poll-text">{answer.text}</span>
              </label>
            {:else}
              <div class="poll-choice">
                <span class="poll-text">{answer.text}</span>
                {#if mine.includes(answer.id)}<span class="poll-mine">{$t('messaging.poll.yourChoice')}</span>{/if}
              </div>
            {/if}
            <span class="poll-count" id="{uid}-count-{i}">{view.count}</span>
          </div>
          <div class="poll-bar" class:poll-bar-none={!view.count} aria-hidden="true"><span style="width: {view.share}%"></span></div>
          {#if view.names}<p class="poll-names" id="{uid}-names-{i}">{view.names}</p>{/if}
        </li>
      {/each}
    </ul>
  </fieldset>

  <p class="poll-note poll-voters">
    {#if result}{voters(result.voters)}{/if}
    {#if result?.ended}
      <span class="poll-ended">{result.endedAt === undefined ? $t('messaging.poll.ended') : $t('messaging.poll.endedOn', { date: moment(result.endedAt) })}</span>
    {/if}
  </p>
  <!-- The line is there before the result, so that the card hardly changes its height when it arrives. -->
  {#if poll.endsAt !== undefined && !result?.ended}
    <p class="poll-note poll-until">{#if result}{$t('messaging.poll.endsOn', { date: moment(poll.endsAt) })}{/if}</p>
  {/if}
  {#if result?.hidden && !readonly}
    <p class="poll-note">{$t('messaging.poll.hiddenUntilEnd')}</p>
  {/if}
  {#if result && !result.ended && !result.hidden && readonly}
    <p class="poll-note">{$t('messaging.poll.archivedNotEnded')}</p>
  {/if}
  <!-- Above the buttons: what will happen is read before the vote. -->
  {#if actionLine}
    <p class="poll-action" id="{uid}-action">
      {actionLine}
      {#if actionLink}<a href={actionLink}>{$t('messaging.poll.actionLink')}</a>{/if}
    </p>
  {/if}

  {#if open && (result || !failed)}
    <!-- The row is there before the result, so that the card hardly changes its height when it arrives.
         aria-disabled, not disabled: the focus stays on a button while its request runs. -->
    <!-- No button takes the place of another, so a second click on the same place sends nothing: the first
         one stays and is inactive once the choice is counted, "End poll" turns into "Cancel" where it is, and
         "Withdraw" comes last. The question and the button that ends the poll open beside the row. -->
    <div class="poll-controls" style:margin-top={lift ? `${lift}px` : undefined}>
      <div class="poll-actions" bind:this={actions}>
        {#if controls}
          <Button
            size="sm"
            aria-disabled={sending || confirming || !unsent}
            onclick={() => { if (unsent && !confirming) void vote(inPollOrder(selected)) }}
          >
            {mine.length === 0 ? $t('messaging.poll.vote') : $t('messaging.poll.change')}
          </Button>
          {#if result?.canEnd}
            <Button
              variant={confirming ? 'outline' : 'ghost'}
              size="sm"
              style={confirming && endWidth ? `width: ${endWidth}px` : undefined}
              data-poll={confirming ? 'keep' : 'end'}
              aria-describedby={confirming ? `${uid}-end-question` : undefined}
              onclick={(e: MouseEvent & { currentTarget: HTMLElement }) => void toggleEnd(e.currentTarget)}
            >
              {confirming ? $t('members.new.cancel') : $t('messaging.poll.end')}
            </Button>
          {/if}
          {#if mine.length > 0}
            <Button
              variant="outline"
              size="sm"
              aria-disabled={sending || confirming}
              onclick={() => { if (!confirming) void vote([]) }}
            >
              {$t('messaging.poll.withdraw')}
            </Button>
          {/if}
        {/if}
      </div>
      {#if controls && confirming}
        <div class="poll-confirm" class:above bind:this={question}>
          <p class="poll-question" id="{uid}-end-question">{$t('messaging.poll.endConfirm')}</p>
          <Button variant="destructive" size="sm" aria-disabled={sending} onclick={() => void end()}>{$t('messaging.poll.end')}</Button>
        </div>
      {/if}
    </div>
  {/if}

  <p class="poll-note poll-binding">{$t('messaging.poll.notBinding')}</p>
  {#if result && (failed || stillHidden)}
    {@render loadFailed()}
  {/if}
  {#if room}
    <div class="poll-room" style="height: {room}px"></div>
  {/if}
</div>

<style>
  .poll {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: 36rem;
    margin-top: 4px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--surface);
    color: var(--ink);
    font-size: 13.5px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .poll:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  /* A fieldset is otherwise as wide as its longest word. */
  fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  legend {
    padding: 0;
    font-weight: 600;
  }
  ul {
    margin: 6px 0 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .poll-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .poll-choice {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
    min-width: 0;
    min-height: var(--touch-target-min);
  }
  label.poll-choice {
    flex-wrap: nowrap;
    cursor: pointer;
  }
  input {
    flex-shrink: 0;
    width: 18px;
    height: 18px;
    margin: 0;
    accent-color: var(--accent);
  }
  /* Native controls are light unless told otherwise. */
  :global(.dark) input {
    color-scheme: dark;
  }
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .poll-text {
    min-width: 0;
  }
  .poll-mine {
    padding: 1px 8px;
    border-radius: 100px;
    background: var(--accent-soft);
    font-size: 11px;
  }
  .poll-count {
    flex-shrink: 0;
    min-width: 5.5em;
    text-align: right;
    color: var(--ink-muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .poll-bar {
    height: 6px;
    border-radius: 100px;
    background: var(--surface-2);
    overflow: hidden;
  }
  /* No count, no track; its room stays. */
  .poll-bar-none {
    visibility: hidden;
  }
  .poll-bar span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .poll-names {
    margin: 4px 0 0;
    color: var(--ink-2);
    font-size: 12px;
  }
  .poll-note {
    margin: 0;
    color: var(--ink-muted);
    font-size: 12px;
  }
  .poll-voters,
  .poll-until {
    min-height: 1.5em;
  }
  .poll-action {
    margin: 0;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    font-size: 12.5px;
  }
  .poll-action a {
    display: inline-block;
    /* A target of its own for a finger. */
    min-height: 24px;
    color: var(--accent-ink, var(--accent));
    text-decoration: underline;
  }
  .poll-ended {
    margin-left: 8px;
    color: var(--ink);
    font-weight: 600;
  }
  .poll-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-height: var(--touch-target-min);
  }
  .poll-controls {
    position: relative;
  }
  .poll-confirm {
    position: absolute;
    z-index: 1;
    top: calc(100% + 8px);
    right: 0;
    left: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--paper);
    box-shadow: var(--popover-shadow);
  }
  .poll-confirm.above {
    top: auto;
    bottom: calc(100% + 8px);
  }
  .poll-question {
    flex: 1 1 14rem;
    margin: 0;
  }
  fieldset[inert] {
    opacity: 0.5;
  }
  .poll :global(button) {
    min-height: var(--touch-target-min);
  }
  .poll :global(button[aria-disabled='true']) {
    opacity: 0.5;
  }
</style>
