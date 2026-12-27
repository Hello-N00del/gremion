<script lang="ts">
  import { t } from '$lib/i18n'
  import { currentIntlTag } from '$lib/i18n/format'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import Icon from '$lib/components/ui/Icon.svelte'
  import { onMount, onDestroy, tick, untrack } from 'svelte'
  import { page } from '$app/stores'
  import { page as pageState } from '$app/state'
  import { invalidate, replaceState } from '$app/navigation'
  import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'
  import type { MatrixMessage, RoomState, Gap } from '$lib/stores/matrix'
  import { callStore, startRoomCall } from '$lib/stores/call-store.svelte'
  import { joinChatStream } from '$lib/stores/chat-stream'
  import { runningCall, watchRunningCalls } from '$lib/stores/running-calls.svelte'
  import { hasRole, Role, type SessionUser } from '$lib/auth'
  import { resolveBrand } from '$lib/brand'
  import { deriveHue, deriveAbbr } from '$lib/governance/committee-color'
  import { toast } from 'svelte-sonner'
  import { REMOVED_SENDER, senderInitials, senderLabel, UNKNOWN_SENDER } from '$lib/components/messaging/sender-label'
  import { groupByDay } from '$lib/components/messaging/day-groups'
  import { mergeMessages } from '$lib/components/messaging/merge-messages'
  import { messageCount, roomCount, unreadMessageCount } from '$lib/components/messaging/count'
  import PollCard from '$lib/components/messaging/PollCard.svelte'
  import MessageFiles from '$lib/components/messaging/MessageFiles.svelte'
  import PollCreateDialog from '$lib/components/messaging/PollCreateDialog.svelte'
  import AttachDialog from '$lib/components/messaging/AttachDialog.svelte'
  import { MEDIA_ACCEPT } from '$lib/components/messaging/attachment-rules'
  import Menu from '$lib/components/primitives/Menu.svelte'
  import type { MenuEntry } from '$lib/components/primitives/types'
  import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '$lib/components/ui/dialog'
  import { Button } from '$lib/components/ui/button'
  import { deleteRequest, goToSignInAgain, needsSignInAgain } from '$lib/auth/sign-in-again'

  let rooms = $derived(Object.values($roomStore))
  // FLOW-MSG-001 (TASK-009 lane B, row 15): archived rooms move to their own
  // "Archiv" section and lose the composer (R23-5 — read-only, history kept).
  let activeRooms = $derived(rooms.filter((r) => !r.archived))
  let archivedRooms = $derived(rooms.filter((r) => r.archived))
  let activeRoom = $derived(
    $selectedRoomId ? $roomStore[$selectedRoomId] : null
  )

  // The conversation as runs of one calendar day each, every run under a separator that names its
  // own day. `clock` only matters for the words "Heute" / "Gestern": it is re-read once a minute so
  // that a page left open over midnight does not keep calling yesterday's messages "Heute".
  const CLOCK_TICK_MS = 60_000
  let clock = $state(Date.now())
  let clockTimer: ReturnType<typeof setInterval> | null = null
  let dayGroups = $derived(
    groupByDay(activeRoom?.messages ?? [], clock, undefined, {
      today: $t('messaging.dayToday'),
      yesterday: $t('messaging.dayYesterday'),
      intlTag: currentIntlTag()
    })
  )
  // One keyed list, so that a message keeps its element when older ones of its day come in above it.
  let rows = $derived(
    dayGroups.flatMap((group) => group.messages.map((msg, i) => ({ msg, label: i === 0 ? group.label : null })))
  )

  let user = $derived($page.data.session?.user as SessionUser | undefined)
  let brand = $derived(resolveBrand($page.data.brand))
  let canStartCall = $derived(user ? hasRole(user.roles, Role.Member) : false)
  // R23-4: create/rename/archive = CouncilAdmin (ITAdmin inherits); hard
  // delete stays ITAdmin-only, checked separately below.
  let isRoomAdmin = $derived(user ? hasRole(user.roles, Role.CouncilAdmin) : false)
  let isITAdmin = $derived(user ? hasRole(user.roles, Role.ITAdmin) : false)
  let callActiveInThisRoom = $derived(
    callStore.status !== 'idle' && callStore.matrixRoomId === ($selectedRoomId ?? '')
  )

  // Phone width: the room list and the conversation are two screens, not two panes. Below the
  // breakpoint (the shell's own column breakpoint, 768 px) exactly one of them is rendered; opening
  // a room shows the conversation, the back control shows the list again. Desktop keeps both.
  const NARROW_QUERY = '(max-width: 767px)'
  let narrow = $state(false)
  let conversationOpen = $state(false)
  let inConversation = $derived(narrow && conversationOpen && !!activeRoom)
  let showList = $derived(!narrow || !inConversation)
  let showMain = $derived(!narrow || inConversation)
  let narrowQuery: MediaQueryList | null = null
  const onNarrowChange = (e: { matches: boolean }) => { narrow = e.matches }

  function backToList() {
    conversationOpen = false
  }

  let messageInput = $state('')
  let sending = $state(false)
  let leaveStream: (() => void) | null = null
  // One toast per outage, not one per reconnect attempt.
  let syncErrorNotified = false
  // MEDIUM (house review, TASK-009 fix round 2): a failed loadRooms() fetch
  // used to fall straight into the same "Keine Räume gefunden." empty-list
  // hint as a genuinely empty account — indistinguishable to the user, and
  // silent to us (no logging at all). Tracked separately so the room list
  // can show a real error state with a retry action instead.
  let roomsLoadError = $state(false)
  // True once loadRooms() got a successful answer. Before that the empty store only means "not
  // loaded yet", so the empty-list copy must not say anything about the user's membership.
  let roomsLoaded = $state(false)
  // /messages?room=<room id>: the room a link names (the archive of the room administration links
  // the history of a room this way). Taken once, with the first room list. A room that is not in
  // that list (a room is only in the list of its members) opens NO other room in its place.
  let linkedRoomPending = true
  let linkedRoomMissing = $state(false)
  const LINKED_ROOM_MISSING = $t('messages.roomNotRoomList')
  // The link is taken once. The address then stops naming the room, so a reload after another room
  // was picked does not jump back to the linked one. Best effort: the address is not worth failing for.
  function forgetLinkedRoomParam() {
    try {
      const url = new URL(pageState.url)
      url.searchParams.delete('room')
      replaceState(url, pageState.state)
    } catch (err) {
      console.error('[messages] the room link could not be removed from the address', { error: err instanceof Error ? err.message : 'unknown error' })
    }
  }

  let totalUnread = $derived(activeRooms.reduce((sum, r) => sum + (r.unreadCount ?? 0), 0))

  // Stable per-room hue + monogram. Matrix rooms carry no org-unit colour, so we
  // derive both deterministically from the roomId (hue) and name (abbr) — the
  // same mechanism the calendar/committee surfaces use (committee-color.ts), so
  // a given room keeps a consistent OU-style colour across reloads.
  function roomHue(roomId: string): number {
    return deriveHue(roomId)
  }
  function roomAbbr(name: string): string {
    return deriveAbbr(name)
  }

  // The name of a delete button says which message it deletes: by whom, and when it was sent.
  function deleteLabel(who: string, ts: number): string {
    if (!ts) return $t('messages.deleteMessageFrom', { sender: who })
    const time = new Date(ts).toLocaleString(currentIntlTag(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    return $t('messages.deleteMessageOf', { sender: who, time })
  }

  // A sender whose name is unknown or removed has an id that names nobody, and may be any number of people:
  // the avatar shows a question mark, not initials that would read as one person's.
  const nameless = (sender: string) => sender === UNKNOWN_SENDER || sender === REMOVED_SENDER

  // Room-list timestamp: HH:MM for today, else DD.MM. (lastMessageTs is in the
  // DTO but was previously unrendered.) 0 / falsy → no time shown.
  function fmtRoomTs(ts: number | undefined): string {
    if (!ts) return ''
    const d = new Date(ts)
    const now = new Date()
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    return sameDay
      ? d.toLocaleTimeString(currentIntlTag(), { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString(currentIntlTag(), { day: '2-digit', month: '2-digit' })
  }

  async function loadRooms() {
    try {
      const res = await fetch('/api/messages/rooms')
      const json = await res.json()
      // The page was left meanwhile: its link and its open room are not acted on any more.
      if (left) return
      if (json.success) {
        roomsLoadError = false
        roomsLoaded = true
        const loaded: Record<string, RoomState> = {}
        for (const r of json.data as Array<{
          roomId: string; name: string; unreadCount: number; lastMessageTs: number; archived?: boolean; encrypted?: boolean
        }>) {
          const kept = $roomStore[r.roomId]
          loaded[r.roomId] = { ...r, messages: kept?.messages ?? [], historyEnd: kept?.historyEnd, gaps: kept?.gaps }
        }
        roomStore.set(loaded)
        const linkedRoomId = linkedRoomPending ? pageState.url.searchParams.get('room') : null
        linkedRoomPending = false
        if (linkedRoomId) {
          forgetLinkedRoomParam()
          if (loaded[linkedRoomId]) {
            void openRoom(linkedRoomId)
          } else {
            linkedRoomMissing = true
            selectedRoomId.set(null)
            toast.error(LINKED_ROOM_MISSING)
          }
          return
        }
        // The open room outlives the page (it is a store). A room that is gone from the list,
        // deleted in the meantime, is not kept: nothing would be open and nothing would be chosen.
        if ($selectedRoomId && !loaded[$selectedRoomId]) selectedRoomId.set(null)
        // On a phone nothing is opened by itself: the list is the first screen.
        if (!$selectedRoomId && !narrow) {
          const firstActive = json.data.find((r: { archived?: boolean }) => !r.archived)
          if (firstActive) selectedRoomId.set(firstActive.roomId)
        }
      } else {
        // A resolved-but-unsuccessful response (json.success === false) is
        // also a load failure, not "zero rooms" — same distinction as below.
        roomsLoadError = true
        console.error('[messages] loadRooms: server reported failure', { body: json })
      }
    } catch (err) {
      if (left) return
      roomsLoadError = true
      console.error('[messages] loadRooms failed', { error: err instanceof Error ? err.message : String(err) })
      toast.error($t('messages.roomsCouldNotBe2'))
    }
  }

  // ── Earlier messages ──
  // The stream fills a room with what its first snapshot holds; the rest comes from the history route.
  // The first sync asks for this many messages, polls and deletions per room (FIRST_SYNC_FILTER in
  // $lib/server/messages/matrix-client.ts, which the page must not import at runtime). The chat server
  // looks only at the newest events of a room for them, votes and calls included, so a room can arrive
  // with fewer although it has more.
  const FIRST_SYNC_LIMIT = 30
  // A page can hold nothing new; one click then asks for the next, up to this many requests.
  const CLICK_REQUEST_LIMIT = 3
  // Every redaction the stream or a deletion on this page reported. All merges apply them, so an
  // answer that was under way when a message was deleted does not bring it back.
  const deletedIds = new Set<string>()
  // Set when the page is left. The rooms stay in their store, but the deletions above end with this
  // page, so an answer that arrives later is dropped; the page opened next asks for itself.
  let left = false
  // Rooms with a history request under way: one at a time per room.
  let loadingHistory = $state<Record<string, boolean>>({})
  // Rooms whose last history request failed: an empty list says so, and not that the room has nothing.
  let historyFailed = $state<Record<string, boolean>>({})
  // Entries per room in the first snapshot of the current stream; null before the first one.
  let snapshotEntries = $state.raw<Map<string, number> | null>(null)
  const askedForSnapshot = new Set<string>()
  let awaitingFirstSnapshot = true
  let chatBody = $state<HTMLElement | null>(null)
  let loadButton = $state<HTMLButtonElement | null>(null)
  let startLine = $state<HTMLElement | null>(null)
  // The row that took over the focus of a button that is gone.
  let focusRowId = $state<string | null>(null)
  // The entries that have a place with missing messages after them, in the open room.
  let placeAfter = $derived(new Set(activeRoom?.gaps?.map((gap) => gap.after)))

  // One history page, newest first; end is null at the start of the room.
  async function fetchHistory(roomId: string, from?: string): Promise<{ messages: MatrixMessage[]; end: string | null }> {
    const query = from ? `?from=${encodeURIComponent(from)}` : ''
    const res = await fetch(`/api/messages/rooms/${encodeURIComponent(roomId)}/messages${query}`)
    if (!res.ok) throw new Error(`status ${res.status}`)
    const data = (await res.json())?.data
    if (!Array.isArray(data?.messages)) throw new Error('an answer without messages')
    return { messages: data.messages, end: data.end || null }
  }

  // ── Missed messages ──
  // A stretch of the room that ends at its newest message, has more before it and holds nothing known does not
  // connect to the list: the place is marked, and nothing of it is asked for by itself. Such a stretch is a batch of
  // the stream that the chat server cut off, or a history page asked for from the newest message. What closes the
  // place is a stretch without a hole that reaches back to the entry before it: a batch, or a page asked for after
  // the place was marked, from the newest message or from the place's own start (or that of a later one). Where a
  // page from the newest message became the end of the earlier messages, the pages asked from there count as well,
  // for the places that were open then.
  // An answer asked for before a place was marked is not taken in: nothing says how far it reaches towards what
  // came after the mark.

  // How often a place was marked, per room.
  const marks = new Map<string, number>()

  // The places that stay open. asked are those the entries start above; toStart: they go back to the room's start.
  function stillOpen(gaps: Gap[], asked: Gap[], entries: MatrixMessage[], toStart = false): Gap[] {
    const ids = new Set(entries.map((entry) => entry.eventId))
    return gaps.filter((gap) => !(asked.includes(gap) && (toStart || ids.has(gap.after))))
  }

  // What a batch of the stream, or a page from the newest message, says about the list it is about to be merged into.
  function placesAfter(room: RoomState, batch: { events: MatrixMessage[]; cutOffAt?: string }): Partial<RoomState> {
    const gaps = stillOpen(room.gaps ?? [], room.gaps ?? [], batch.events)
    const ids = new Set(batch.events.map((entry) => entry.eventId))
    if (!batch.cutOffAt || room.messages.some((entry) => ids.has(entry.eventId))) return { gaps }
    const after = room.messages.at(-1)?.eventId
    marks.set(room.roomId, (marks.get(room.roomId) ?? 0) + 1)
    // Nothing held: the history before this batch starts where it was cut off, so the start is not known.
    if (!after) return { gaps, historyEnd: batch.cutOffAt }
    return { gaps: [...gaps.filter((gap) => gap.after !== after), { after, from: batch.cutOffAt }] }
  }

  // Puts a page into its own room, open or not, and keeps the message at the top of the view where it
  // is: the browser's scroll anchoring does that in most places, and what it has left is measured and
  // scrolled here (at the very top it does nothing). A first page loaded again leaves a position that is
  // already set, unless nothing was held when it was asked for: the list then begins with that page.
  // At the start of the room the line takes the place of the button, and its focus if it had it; a filled place
  // hands the focus of its button to the entry before it. asked are the places that were open when the page was
  // asked for and that it starts above; mustMeet: it was asked for from the newest message while entries were held;
  // with gap, the page is one of that place, and the position at the top of the list stays as it is. Returns whether the page changed what the person sees: entries that were new, or a place it marked.
  async function addHistory(
    roomId: string,
    history: { messages: MatrixMessage[]; end: string | null },
    byHand: boolean,
    asked: Gap[],
    mustMeet: boolean,
    gap?: Gap
  ): Promise<boolean> {
    const body = $selectedRoomId === roomId ? chatBody : null
    const viewTop = body?.getBoundingClientRect().top ?? 0
    const row = Array.from(body?.querySelectorAll<HTMLElement>('.msg') ?? []).find(
      (el) => el.getBoundingClientRect().bottom > viewTop
    )
    const rowTop = row?.getBoundingClientRect().top ?? 0
    const onButton = body !== null && document.activeElement === loadButton
    historyFailed[roomId] = false
    const onPlace = body?.contains(document.activeElement) ? document.activeElement?.closest<HTMLElement>('.chat-gap') : null
    let changed = false
    roomStore.update((store) => {
      const room = store[roomId]
      if (!room) return store
      const messages = mergeMessages(room.messages, [...history.messages].reverse(), deletedIds)
      changed = messages.length > room.messages.length
      // Such a page that holds nothing known does not connect to the list. Its end says nothing about what lies
      // before the first entry.
      const ids = new Set(history.messages.map((entry) => entry.eventId))
      if (mustMeet && history.end !== null && !room.messages.some((entry) => ids.has(entry.eventId))) {
        changed = true
        return { ...store, [roomId]: { ...room, messages, ...placesAfter(room, { events: history.messages, cutOffAt: history.end }) } }
      }
      const toStart = history.end === null
      const takesEnd = toStart || (!gap && (byHand || !mustMeet || room.historyEnd === undefined))
      const gaps = stillOpen(room.gaps ?? [], asked, history.messages, toStart).map((open) => {
        if (open === gap && history.end !== null) return { ...open, from: history.end }
        return takesEnd && asked.includes(open) ? { ...open, belowHistoryEnd: true } : open
      })
      const historyEnd = takesEnd ? history.end : room.historyEnd
      return { ...store, [roomId]: { ...room, messages, historyEnd, gaps } }
    })
    await tick()
    if (body && row?.isConnected) body.scrollTop += row.getBoundingClientRect().top - rowTop
    if (onButton) startLine?.focus({ preventScroll: true })
    if (onPlace && !onPlace.isConnected) {
      focusRowId = onPlace.dataset.after ?? null
      await tick()
      messageRow(focusRowId!)?.focus({ preventScroll: true })
    }
    return changed
  }

  async function loadFirstPage(roomId: string) {
    loadingHistory[roomId] = true
    const asked = $roomStore[roomId]?.gaps ?? []
    const mustMeet = !!$roomStore[roomId]?.messages.length
    const marked = marks.get(roomId)
    try {
      const history = await fetchHistory(roomId)
      if (left) return
      if (marks.get(roomId) === marked) await addHistory(roomId, history, false, asked, mustMeet)
      // Not taken in, and still nothing to show: the effect below asks once more.
      else if (!$roomStore[roomId]?.messages.length) askedForSnapshot.delete(roomId)
    } catch (err) {
      historyFailed[roomId] = true
      console.error('[messages] loading the first history page failed', { roomId, error: err instanceof Error ? err.message : String(err) })
    } finally {
      loadingHistory[roomId] = false
    }
  }

  // One click on a load button: the one at the top of the list, or, with after, the one of the place after that entry.
  async function loadEarlier(roomId: string, after?: string) {
    if (loadingHistory[roomId]) return
    loadingHistory[roomId] = true
    try {
      for (let request = 0; request < CLICK_REQUEST_LIMIT; request++) {
        const room = $roomStore[roomId]
        const gaps = room?.gaps ?? []
        const at = gaps.findIndex((open) => open.after === after)
        if (!room || (after === undefined ? room.historyEnd === null : at < 0)) break
        const gap = after === undefined ? undefined : gaps[at]
        const from = gap ? gap.from : (room.historyEnd ?? undefined)
        const marked = marks.get(roomId)
        const history = await fetchHistory(roomId, from)
        if (left) break
        // A place was marked while this ran: asked again, from what is known now.
        if (marks.get(roomId) !== marked) continue
        // The places the page starts above: its own and those before it; from the newest message every one;
        // from the end of the earlier messages those marked before that end was taken from a page above them.
        const asked = gap
          ? gaps.slice(0, at + 1)
          : from === undefined ? gaps : gaps.filter((open) => open.belowHistoryEnd)
        const mustMeet = from === undefined && room.messages.length > 0
        if (await addHistory(roomId, history, true, asked, mustMeet, gap)) break
      }
    } catch (err) {
      historyFailed[roomId] = true
      console.error('[messages] loading earlier messages failed', { roomId, error: err instanceof Error ? err.message : String(err) })
      if (!left) toast.error($t('messages.earlierLoadFailed'))
    } finally {
      loadingHistory[roomId] = false
    }
  }

  // By itself, at most once per first snapshot: the first history page of the open room, when the
  // snapshot brought it fewer entries than the limit, and again after an answer that was not taken in
  // while the list is empty. A request already under way is waited for.
  let openRoomId = $derived(activeRoom?.roomId ?? null)
  $effect(() => {
    const roomId = openRoomId
    const entries = snapshotEntries
    if (!roomId || !entries || loadingHistory[roomId] || askedForSnapshot.has(roomId)) return
    if ((entries.get(roomId) ?? 0) >= FIRST_SYNC_LIMIT) return
    askedForSnapshot.add(roomId)
    untrack(() => void loadFirstPage(roomId))
  })

  // ── Polls: when a card asks for its result again ──
  // Votes and end events per poll id, as the stream reports them.
  let pollChanges = $state<Record<string, number>>({})
  // Times the stream opened again after a break. A first snapshot leaves votes out, so every card asks once.
  let streamReopened = $state(0)
  let streamBroke = false

  onMount(async () => {
    clockTimer = setInterval(() => { clock = Date.now() }, CLOCK_TICK_MS)
    if (typeof window.matchMedia === 'function') {
      narrowQuery = window.matchMedia(NARROW_QUERY)
      narrow = narrowQuery.matches
      narrowQuery.addEventListener('change', onNarrowChange)
    }
    syncStatus.set('connecting')
    await loadRooms()
    // Left while the rooms were loading: a stream opened now would never be closed.
    if (left) return

    // fresh: the first batch of the stream is what fills the rooms
    leaveStream = joinChatStream({
      open: () => {
        // Every stream that opens, the first one and each reconnect, starts with a first snapshot.
        awaitingFirstSnapshot = true
        if (streamBroke) {
          streamBroke = false
          streamReopened++
        }
        syncStatus.set('live')
      },
      error: () => {
        streamBroke = true
        syncStatus.set('error')
      },
      // Server-side sync failure. It arrives as a NAMED event so it never reaches
      // onmessage below, whose parser only understands the { nextBatch, rooms }
      // snapshot shape — an error object there was silently dropped. The server
      // closes the stream right after sending this, so EventSource reconnects on
      // its own retry interval (onopen then restores "live").
      syncError: () => {
        syncStatus.set('error')
        if (!syncErrorNotified) {
          syncErrorNotified = true
          toast.error($t('messages.matrixSyncInterruptedConnection'))
        }
      },
      message: (data) => {
        try {
          const sync = JSON.parse(data) as {
            nextBatch: string
            rooms: Array<{
              roomId: string; events: MatrixMessage[]; unreadCount: number; redactions?: string[]; pollUpdates?: string[]; cutOffAt?: string
            }>
          }
          // Real data flowed again — re-arm the outage toast. Deliberately NOT on
          // onopen: a permanently failing sync reconnects every 15 s, and re-arming
          // there would toast on every cycle.
          syncErrorNotified = false
          for (const r of sync.rooms) for (const eventId of r.redactions ?? []) deletedIds.add(eventId)
          for (const r of sync.rooms) for (const pollId of r.pollUpdates ?? []) pollChanges[pollId] = (pollChanges[pollId] ?? 0) + 1
          roomStore.update((store) => {
            const updated = { ...store }
            for (const r of sync.rooms) {
              if (updated[r.roomId]) {
                updated[r.roomId] = {
                  ...updated[r.roomId],
                  ...placesAfter(updated[r.roomId]!, r),
                  messages: mergeMessages(updated[r.roomId].messages, r.events, deletedIds),
                  unreadCount: r.unreadCount
                }
              }
            }
            return updated
          })
          if (awaitingFirstSnapshot) {
            awaitingFirstSnapshot = false
            askedForSnapshot.clear()
            // A room that is not in the list got none of its entries.
            snapshotEntries = new Map(
              sync.rooms.filter((r) => $roomStore[r.roomId]).map((r) => [r.roomId, r.events.length])
            )
          }
        } catch (err) {
          // The kind of error only: its message can quote what the batch held.
          console.error('[messages] a batch of the stream was not taken in', { error: err instanceof Error ? err.name : 'unknown error' })
        }
      },
    }, { fresh: true })
  })

  onMount(() => watchRunningCalls())

  onDestroy(() => {
    left = true
    narrowQuery?.removeEventListener('change', onNarrowChange)
    leaveStream?.()
    if (clockTimer !== null) clearInterval(clockTimer)
  })

  // Open a room: select it, then mark it read so its unread count clears both
  // here (room list) and in the shell/sidebar badge. We optimistically zero the
  // local unreadCount, POST the read marker (passing the newest known eventId if
  // we have one — else the server resolves the room's latest event), and
  // invalidate('app:unread') so +layout.server re-runs loadUnread and the bell /
  // sidebar badge re-derive from the authoritative Matrix count.
  async function openRoom(roomId: string) {
    selectedRoomId.set(roomId)
    conversationOpen = true
    linkedRoomMissing = false

    const room = $roomStore[roomId]
    if (!room || room.unreadCount === 0) return

    roomStore.update((store) =>
      store[roomId] ? { ...store, [roomId]: { ...store[roomId], unreadCount: 0 } } : store
    )

    const lastEventId = room.messages.at(-1)?.eventId
    try {
      await fetch(`/api/messages/rooms/${encodeURIComponent(roomId)}/read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(lastEventId ? { eventId: lastEventId } : {})
      })
      await invalidate('app:unread')
    } catch {
      // Non-fatal — the badge will reconcile on the next navigation / sync.
    }
  }

  // The text that is being sent, with the key it keeps while it is sent again unchanged: the server then puts it in
  // the room once (send-once.ts). A sent text, another text or room, and an emptied field end it. A field emptied
  // or changed while the text is on its way does not at once: its answer can still be lost, and the same words are
  // then that message. That holds for two minutes (`until`); the same words later are a message of their own. Once
  // they stand in the field again within that time, the limit is gone, however much later they are sent.
  // `unanswered`: a try under this key got no clear answer, so the message may stand in the room.
  let unsent: { roomId: string; body: string; sendId: string; unanswered?: boolean; until?: number } | null = null
  $effect(() => {
    const text = messageInput.trim()
    if (!text && !untrack(() => sending)) unsent = null
    else if (text === unsent?.body && unsent.until !== undefined && Date.now() <= unsent.until) unsent.until = undefined
  })
  const CHANGED_KEY_MS = 2 * 60_000
  // After this the answer counts as lost.
  const SEND_LIMIT_MS = 30_000
  // Set when the field holds something else than the text on its way: what stands in it later was typed anew, also
  // when it reads the same.
  let typedAnew = false
  function typed(value: string) {
    if (value.trim() !== unsent?.body) typedAnew = true
  }

  async function sendMessage() {
    const roomId = $selectedRoomId
    const body = messageInput.trim()
    // Enter is not held back by the disabled button.
    if (sending || !roomId || !body) return
    const firstTry = unsent?.roomId !== roomId || unsent.body !== body || (unsent.until !== undefined && Date.now() > unsent.until)
    if (firstTry) unsent = { roomId, body, sendId: crypto.randomUUID() }
    const attempt = unsent!
    sending = true
    typedAnew = false
    const limit = new AbortController()
    const timer = setTimeout(() => limit.abort(), SEND_LIMIT_MS)
    try {
      // #208: a non-2xx response does not throw — check res.ok before clearing
      // the input so a rejected send isn't silently treated as delivered.
      const res = await fetch(`/api/messages/rooms/${encodeURIComponent(roomId)}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body, sendId: attempt.sendId, firstTry }),
        signal: limit.signal
      })
      if (!res.ok) {
        // Only a refusal says that the message is not there, and only of the try it answers. It may be there after a
        // server error.
        if (res.status >= 500) attempt.unanswered = true
        toast.error($t(attempt.unanswered ? 'messages.sendNoAnswer' : 'messages.messageCouldNotBe'))
        return
      }
      unsent = null
      // Only what was sent is taken out; what was typed meanwhile stays, and so does a text that the page put there
      // itself (a closed file dialog gives its text back without a key press).
      if (!typedAnew && messageInput.trim() === body) messageInput = ''
    } catch {
      attempt.unanswered = true
      toast.error($t('messages.sendNoAnswer'))
    } finally {
      clearTimeout(timer)
      sending = false
      if (unsent === attempt && messageInput.trim() !== body) attempt.until = Date.now() + CHANGED_KEY_MS
    }
  }

  // ── Deleting a message (issue 208): own messages in an active room; room admins every message ──
  // Who may really delete is decided by the server; this only decides where the action is offered.
  let pendingDelete = $state.raw<{ roomId: string; eventId: string } | null>(null)
  let deleteReason = $state('')
  let deletingMessage = $state(false)
  // The step cannot be closed while the request runs, so the request gives up after this long.
  const DELETE_LIMIT_MS = 30_000
  // The message the typed reason is for: it stays there, also after a refused deletion.
  let reasonFor: string | null = null

  function askDelete(eventId: string) {
    const roomId = $selectedRoomId
    if (!roomId) return
    if (eventId !== reasonFor) deleteReason = ''
    reasonFor = eventId
    pendingDelete = { roomId, eventId }
  }

  function closeDelete() {
    if (deletingMessage || !pendingDelete) return
    const { eventId } = pendingDelete
    pendingDelete = null
    void keepFocusAt(() => messageRow(eventId))
  }

  const messageRow = (eventId: string) =>
    Array.from(chatBody?.querySelectorAll<HTMLElement>('.msg') ?? []).find((row) => row.dataset.event === eventId)

  // When what had the focus is gone, it goes to what stands for it instead of falling to the page. The view does not
  // move for it: the person may have scrolled on since.
  async function keepFocusAt(place: () => HTMLElement | null | undefined) {
    await tick()
    if (document.activeElement === document.body) place()?.focus({ preventScroll: true })
  }
  // A deletion takes the buttons of its row, and a view that belongs to them: the focus stays at the row. Only a
  // deleted row takes it. A room dialog can take the button that opened it: the focus then goes to the name of the
  // room, or, after a room was deleted, to the button for a new one.
  let roomName = $state<HTMLElement | null>(null)
  let newRoomButton = $state<HTMLButtonElement | null>(null)

  // Before the rows change: a deletion from the stream can take what has the focus.
  $effect.pre(() => {
    void rows
    const focused = untrack(() => document.activeElement?.closest<HTMLElement>('.msg'))
    if (focused) void keepFocusAt(() => (focused.isConnected ? focused : undefined))
  })

  function deleteFailure(status: number, code: unknown): string {
    switch (code) {
      case 'forbidden': return $t('messages.deleteForbidden')
      case 'room_archived': return $t('messages.deleteRoomArchived')
      case 'not_found': return $t('messages.deleteNotFound')
      case 'chat_unavailable': return $t('messages.deleteChatUnavailable')
      // A server error that is none of the above does not say whether the message is gone.
      default: return status >= 500 ? $t('messages.deleteNoAnswer') : $t('messages.deleteFailed')
    }
  }

  async function confirmDeleteMessage() {
    if (!pendingDelete || deletingMessage) return
    const { roomId, eventId } = pendingDelete
    const reason = deleteReason.trim()
    deletingMessage = true
    const limit = new AbortController()
    const timer = setTimeout(() => limit.abort(), DELETE_LIMIT_MS)
    try {
      const res = await deleteRequest(
        `/api/messages/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(eventId)}`,
        {
          signal: limit.signal,
          ...(reason ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) } : {})
        }
      )
      if (!res) return
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        console.error('[messages] deleting a message failed', { roomId, status: res.status, body })
        // Deleted, and only the entry in the record is missing: taken as deleted below.
        if (body?.error !== 'deleted_audit_owed') {
          toast.error(deleteFailure(res.status, body?.error))
          return
        }
        toast.error($t('messages.deleteRecordOwed'))
      }
      // The server has deleted it: show that now, not only when the sync brings the redaction.
      deletedIds.add(eventId)
      roomStore.update((store) =>
        store[roomId]
          ? { ...store, [roomId]: { ...store[roomId], messages: mergeMessages(store[roomId].messages, [], [eventId]) } }
          : store
      )
    } catch (err) {
      console.error('[messages] deleting a message threw', { roomId, error: err instanceof Error ? err.message : String(err) })
      toast.error($t('messages.deleteNoAnswer'))
    } finally {
      clearTimeout(timer)
      deletingMessage = false
      pendingDelete = null
      void keepFocusAt(() => messageRow(eventId))
    }
  }

  // ── The paperclip: what can be attached to a room. A new poll is one kind of attachment. ──
  // The room the poll dialog was opened for; it stays that room, whatever is selected meanwhile.
  let pollRoomId = $state<string | null>(null)

  // Photos, videos and one file: the picker of the device opens inside the click, because browsers refuse it
  // later. The dialog opens for what was chosen, and stays with the room of the menu entry.
  let mediaPicker = $state<HTMLInputElement>()
  let filePicker = $state<HTMLInputElement>()
  let pickedFor: string | null = null
  let attach = $state.raw<{ roomId: string; kind: 'media' | 'file'; files: File[]; text: string } | null>(null)

  function pick(picker: HTMLInputElement | undefined) {
    pickedFor = $selectedRoomId
    picker?.click()
  }

  function picked(event: Event, kind: 'media' | 'file') {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    // Emptied, so that the same file can be chosen again.
    input.value = ''
    if (files.length && pickedFor) attach = { roomId: pickedFor, kind, files, text: messageInput }
  }

  function closeAttach(row?: string) {
    if (row !== undefined) messageInput = row
    attach = null
  }

  // The menu hands the focus back to the paperclip as it closes; a dialog takes it from there and returns it.
  let attachEntries = $derived<MenuEntry[]>([
    { id: 'media', label: $t('messaging.files.media'), icon: mediaIcon, onSelect: () => pick(mediaPicker) },
    { id: 'file', label: $t('messaging.files.file'), icon: fileIcon, onSelect: () => pick(filePicker) },
    { id: 'poll', label: $t('messaging.poll.menu'), icon: pollIcon, onSelect: () => (pollRoomId = $selectedRoomId) }
  ])

  // ── Row 15: admin-only "Raum erstellen" (FLOW-MSG-001 / rows-plan.md S2.6) ──
  let showCreateDialog = $state(false)
  let creatableUnits = $state<Array<{ id: string; name: string }>>([])
  let createUnitId = $state('')
  let createRoomName = $state('')
  let creating = $state(false)

  async function openCreateDialog() {
    showCreateDialog = true
    createUnitId = ''
    createRoomName = ''
    creatableUnits = []
    try {
      const res = await fetch('/api/governance/committees')
      if (res.ok) {
        const json = await res.json()
        creatableUnits = (json.data as Array<{ id: string; name: string; wants_matrix_room: boolean }>)
          .filter((u) => !u.wants_matrix_room)
          .map((u) => ({ id: u.id, name: u.name }))
      }
    } catch {
      creatableUnits = []
    }
  }
  function closeCreateDialog() {
    showCreateDialog = false
  }

  // The route answers codes and English texts. They are said in the page's own words; none is shown as it came.
  function createRoomFailure(status: number, code: unknown): string {
    if (code === 'MATRIX_UNAVAILABLE') return $t('messages.roomCreateChatUnavailable')
    // A server error does not say whether the room is there: the request can fail after the room was made.
    if (status >= 500) return $t('messages.roomCreateUnclear')
    // The text of a 404 names ids; the status says enough.
    if (status === 404) return $t('messages.roomCreateNotFound')
    switch (code) {
      case 'room already exists': return $t('messages.roomCreateExists')
      default: return $t('messages.roomCouldNotBe4')
    }
  }

  async function submitCreateRoom() {
    if (creating) return
    if (!createUnitId) {
      toast.error($t('messages.pleaseSelectCommitteeInitiative'))
      return
    }
    creating = true
    try {
      const res = await fetch('/api/messages/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orgUnitId: createUnitId, name: createRoomName || undefined })
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        console.error('[messages] submitCreateRoom failed', { status: res.status, body })
        toast.error(createRoomFailure(res.status, body?.error))
        return
      }
      const body = await res.json()
      const roomId = body.data.roomId as string
      const unitName = creatableUnits.find((u) => u.id === createUnitId)?.name ?? roomId
      roomStore.update((store) => ({
        ...store,
        [roomId]: {
          roomId, name: createRoomName || unitName, unreadCount: 0, lastMessageTs: 0, messages: [], archived: false
        }
      }))
      selectedRoomId.set(roomId)
      conversationOpen = true
      closeCreateDialog()
      void keepFocusAt(() => roomName)
    } catch (err) {
      console.error('[messages] submitCreateRoom threw', { error: err instanceof Error ? err.message : String(err) })
      // No answer, or one that cannot be read.
      toast.error($t('messages.roomCreateUnclear'))
    } finally {
      creating = false
    }
  }

  // ── Row 15: room header "Einstellungen" — rename / archive / (ITAdmin) delete ──
  let settingsRoomId = $state<string | null>(null)
  let settingsName = $state('')
  let settingsOrgUnitId = $state<string | null>(null)
  // DEFECT 2 (TASK-009 fu1, live e2e): the unit lookup below is async (an
  // O(units) sequential-ledger-reads GET on the server) — Speichern /
  // Archivieren / Löschen used to be enabled the instant the dialog opened,
  // before settingsOrgUnitId ever resolved. A click in that window hit the
  // "Raum-Zuordnung nicht gefunden" toast-and-noop path in
  // saveSettingsName/confirmArchive/confirmDelete, and a 404 from the lookup
  // was indistinguishable from "still loading" to the user. These two flags
  // gate the actions explicitly instead.
  let settingsLoading = $state(false)
  let settingsLoadError = $state(false)
  let settingsBusy = $state(false)
  let settingsConfirm = $state<'archive' | 'delete' | null>(null)
  // LOW (TASK-009 fu1 round 2 verifier): the previous stale-response guard
  // compared only roomId, so a rapid close/reopen of the SAME room (open A,
  // close, reopen A while the first /unit lookup is still in flight) let a
  // slower first call's failure land AFTER a second, successful call for
  // that same room had already resolved — settingsLoadError stuck at true
  // forever even though a good settingsOrgUnitId was already in hand. A
  // monotonic per-call token (bumped on every openSettings(), never
  // reused/reset by roomId) makes each in-flight call check "am I still the
  // MOST RECENT call", not "is the room still the same one", so two calls
  // for the same room are still ordered correctly.
  let settingsReqToken = 0

  async function openSettings(room: RoomState) {
    const req = ++settingsReqToken
    const openedRoomId = room.roomId
    settingsRoomId = openedRoomId
    settingsName = room.name
    settingsOrgUnitId = null
    settingsConfirm = null
    settingsLoading = true
    settingsLoadError = false
    try {
      const res = await fetch(`/api/messages/rooms/${encodeURIComponent(openedRoomId)}/unit`)
      // Only apply the result if this is still the MOST RECENT openSettings()
      // call — a later call (even for the same room) always wins over an
      // earlier one still in flight.
      if (res.ok) {
        const json = await res.json()
        // Re-check after the second await too — res.json() is itself async,
        // so a newer call could have started in the time it took to parse
        // the body.
        if (req === settingsReqToken) settingsOrgUnitId = json.data.orgUnitId
      } else if (req === settingsReqToken) {
        console.error('[messages] openSettings: unit lookup returned non-2xx', {
          roomId: openedRoomId, status: res.status,
        })
        settingsLoadError = true
      }
    } catch (err) {
      console.error('[messages] openSettings: unit lookup failed', {
        roomId: openedRoomId, error: err instanceof Error ? err.message : String(err),
      })
      if (req === settingsReqToken) settingsLoadError = true
    } finally {
      // Same guard as above: a slower PREVIOUS lookup finishing after a
      // newer openSettings() call has already started its own (and set
      // settingsLoading = true again) must not clear the newer call's
      // loading state out from under it.
      if (req === settingsReqToken) settingsLoading = false
    }
  }
  function closeSettings() {
    settingsRoomId = null
    settingsConfirm = null
  }
  // After an action: the dialog of its room closes, also one opened again meanwhile, not that of another room.
  function closeSettingsOf(roomId: string) {
    if (settingsRoomId === roomId) closeSettings()
  }
  // Without the unit of the room no action can be sent. While one runs, the buttons only wait: they stay
  // focusable (aria-disabled), so that the focus does not fall out of the dialog.
  let settingsActionsDisabled = $derived(settingsLoading || settingsLoadError)

  // The question takes the place of the button that asked it, and gives it back: the focus goes along.
  let settingsActions = $state<HTMLElement | null>(null)
  async function askSettings(question: 'archive' | 'delete') {
    if (settingsBusy) return
    settingsConfirm = question
    await tick()
    settingsActions?.querySelector<HTMLElement>('[data-answer="no"]')?.focus()
  }
  async function dropQuestion() {
    const asked = settingsConfirm
    settingsConfirm = null
    await tick()
    settingsActions?.querySelector<HTMLElement>(`[data-ask="${asked}"]`)?.focus()
  }

  async function saveSettingsName() {
    if (settingsBusy) return
    const roomId = settingsRoomId
    const orgUnitId = settingsOrgUnitId
    const newName = settingsName
    if (!roomId || !orgUnitId) {
      toast.error($t('messages.roomAssignmentNotFound'))
      return
    }
    settingsBusy = true
    try {
      const res = await fetch(`/api/messages/rooms/${encodeURIComponent(roomId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orgUnitId, name: newName })
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        console.error('[messages] saveSettingsName failed', { roomId, status: res.status, body })
        toast.error($t('messages.roomCouldNotBe3'))
        return
      }
      roomStore.update((store) =>
        store[roomId] ? { ...store, [roomId]: { ...store[roomId], name: newName } } : store
      )
      toast.success($t('messages.roomRenamed', { name: newName }))
      closeSettingsOf(roomId)
    } catch (err) {
      console.error('[messages] saveSettingsName threw', { roomId, error: err instanceof Error ? err.message : String(err) })
      toast.error($t('messages.roomCouldNotBe3'))
    } finally {
      settingsBusy = false
    }
  }

  async function confirmArchive() {
    if (settingsBusy) return
    const roomId = settingsRoomId
    const orgUnitId = settingsOrgUnitId
    if (!roomId || !orgUnitId) return
    settingsBusy = true
    try {
      const res = await fetch(`/api/messages/rooms/${encodeURIComponent(roomId)}/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orgUnitId })
      })
      if (await needsSignInAgain(res)) {
        goToSignInAgain()
        return
      }
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        console.error('[messages] confirmArchive failed', { roomId, status: res.status, body })
        toast.error($t('messages.roomCouldNotBe2'))
        return
      }
      roomStore.update((store) =>
        store[roomId] ? { ...store, [roomId]: { ...store[roomId], archived: true } } : store
      )
      toast.success($t('messages.roomArchived'))
      closeSettingsOf(roomId)
      void keepFocusAt(() => roomName)
    } catch (err) {
      console.error('[messages] confirmArchive threw', { roomId, error: err instanceof Error ? err.message : String(err) })
      toast.error($t('messages.roomCouldNotBe2'))
    } finally {
      settingsBusy = false
    }
  }

  async function confirmDelete() {
    if (settingsBusy) return
    const roomId = settingsRoomId
    const orgUnitId = settingsOrgUnitId
    if (!roomId || !orgUnitId) return
    settingsBusy = true
    try {
      const res = await deleteRequest(
        `/api/messages/rooms/${encodeURIComponent(roomId)}?orgUnitId=${encodeURIComponent(orgUnitId)}`
      )
      if (!res) return
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        console.error('[messages] confirmDelete failed', { roomId, status: res.status, body })
        toast.error($t('messages.roomCouldNotBe'))
        return
      }
      roomStore.update((store) => {
        const { [roomId]: _removed, ...rest } = store
        return rest
      })
      if ($selectedRoomId === roomId) selectedRoomId.set(null)
      closeSettingsOf(roomId)
      void keepFocusAt(() => newRoomButton)
    } catch (err) {
      console.error('[messages] confirmDelete threw', { roomId, error: err instanceof Error ? err.message : String(err) })
      toast.error($t('messages.roomCouldNotBe'))
    } finally {
      settingsBusy = false
    }
  }
</script>

<PageTitle title={$t('nav.messages')} />

{#snippet paperclipIcon()}<Icon name="attach" size={18} />{/snippet}
{#snippet mediaIcon()}<Icon name="image" size={18} />{/snippet}
{#snippet fileIcon()}<Icon name="file" size={18} />{/snippet}
{#snippet pollIcon()}<Icon name="poll" size={18} />{/snippet}

<div class="chat-shell" class:narrow>
  <!-- Room list -->
  {#if showList}
  <aside class="room-list">
    <div class="room-list-head">
      <div class="eyebrow">{$t('nav.item.chat')}</div>
      <div class="room-list-title-row">
        <h3 class="room-list-title">{$t('nav.item.rooms')}</h3>
        {#if isRoomAdmin}
          <button type="button" class="btn btn-ghost btn-sm" bind:this={newRoomButton} onclick={openCreateDialog} title={$t('messages.createRoom')}>
            <Icon name="plus" size={14} /> {$t('messages.createRoom')}
          </button>
        {/if}
        <div class="sync-state">
          {#if $syncStatus === 'live'}
            <span class="sync-dot live" aria-hidden="true"></span><span class="mono">{$t('messages.live')}</span>
          {:else if $syncStatus === 'connecting'}
            <span class="sync-dot" aria-hidden="true"></span><span class="mono">{$t('messages.connecting')}</span>
          {:else}
            <span class="sync-dot err" aria-hidden="true"></span><span class="mono">{$t('messages.error')}</span>
          {/if}
        </div>
      </div>
      {#if rooms.length > 0}
        <div class="room-list-sub mono">{$t('messages.unread', { v: roomCount(activeRooms.length), totalUnread })}</div>
      {/if}
    </div>

    {#each activeRooms as room (room.roomId)}
      {@const hue = roomHue(room.roomId)}
      <button
        type="button"
        class="room-item"
        class:active={$selectedRoomId === room.roomId}
        onclick={() => void openRoom(room.roomId)}
      >
        <div class="ravatar" style="--c-hue: {hue};">{roomAbbr(room.name)}</div>
        <div class="r-meta">
          <div class="r-top">
            <span class="r-name">{room.name}</span>
            {#if room.lastMessageTs}
              <span class="r-time mono">{fmtRoomTs(room.lastMessageTs)}</span>
            {/if}
          </div>
          <div class="r-preview">
            <span class="mono r-members">{$t('messages.matrixRoom')}</span>
            {#if room.unreadCount > 0}
              <span class="unread" aria-label={unreadMessageCount(room.unreadCount)}>{room.unreadCount}</span>
            {/if}
          </div>
        </div>
      </button>
    {:else}
      {#if roomsLoadError}
        <div class="room-empty mono">
          {$t('messages.roomsCouldNotBe')}
          <button type="button" class="btn btn-ghost btn-sm" onclick={() => void loadRooms()}>{$t('error.action.retry')}</button>
        </div>
      {:else if roomsLoaded && archivedRooms.length === 0}
        <!-- Only after the first successful answer, and only when nothing is archived either:
             an empty store before that (or an archive-only list) does not mean "no body". The
             wording stays conditional because a body without a room yet looks the same. -->
        <div class="room-empty mono">
          {$t('messages.noRoomsFoundIf')}
        </div>
      {:else if roomsLoaded}
        <div class="room-empty mono">{$t('messages.noActiveRooms')}</div>
      {/if}
    {/each}

    {#if archivedRooms.length > 0}
      <div class="archiv-section">
        <div class="archiv-head mono">{$t('messages.archive')}</div>
        {#each archivedRooms as room (room.roomId)}
          {@const hue = roomHue(room.roomId)}
          <button
            type="button"
            class="room-item archived"
            class:active={$selectedRoomId === room.roomId}
            onclick={() => { selectedRoomId.set(room.roomId); conversationOpen = true }}
          >
            <div class="ravatar" style="--c-hue: {hue};">{roomAbbr(room.name)}</div>
            <div class="r-meta">
              <div class="r-top"><span class="r-name">{room.name}</span></div>
              <div class="r-preview"><span class="mono r-members">{$t('messages.archivedReadOnly')}</span></div>
            </div>
          </button>
        {/each}
      </div>
    {/if}
  </aside>
  {/if}

  <!-- Message area -->
  {#if showMain}
  <div class="chat-main">
    {#if activeRoom}
      {@const hue = roomHue(activeRoom.roomId)}
      <div class="chat-head">
        {#if narrow}
          <button type="button" class="btn btn-ghost btn-sm chat-back" onclick={backToList} aria-label={$t('messages.backRoomList')} title={$t('messages.backRoomList')}>
            <Icon name="chevron-left" size={18} />
          </button>
        {/if}
        <div class="ravatar" style="--c-hue: {hue};">{roomAbbr(activeRoom.name)}</div>
        <div class="chat-head-text">
          <div class="chat-head-name" tabindex="-1" bind:this={roomName}>{activeRoom.name}</div>
          <div class="chat-head-sub mono">
            {messageCount(activeRoom.messages.length)}
            {#if activeRoom.encrypted === true} {$t('messages.endEndEncrypted')}{:else if activeRoom.encrypted === false} {$t('messages.transportEncrypted')}{/if}
            {#if activeRoom.archived} {$t('messages.archived')}{/if}
          </div>
        </div>

        <div class="chat-head-actions">
        {#if isRoomAdmin && !activeRoom.archived}
          <button type="button" class="btn btn-sm" onclick={() => openSettings(activeRoom!)} title={$t('nav.settings')}>
            <Icon name="settings" size={14} /> {$t('nav.settings')}
          </button>
        {/if}

        {#if canStartCall && !activeRoom.archived && (callActiveInThisRoom || !runningCall(activeRoom.roomId))}
          {#if callActiveInThisRoom}
            <span class="call-live" aria-label={$t('messages.callProgress')}>
              <span class="call-live-dot" aria-hidden="true"></span> {$t('messages.callProgress')}
            </span>
          {:else}
            <button
              type="button"
              class="btn btn-sm"
              onclick={() => startRoomCall(activeRoom.roomId, activeRoom.name)}
              title={$t('messages.startElementCall')}
            >
              <Icon name="video" size={14} /> Element Call
            </button>
          {/if}
        {/if}
        </div>
      </div>

      {#if !activeRoom.archived && !callActiveInThisRoom && runningCall(activeRoom.roomId)}
        <div class="call-notice" role="status">
          <span class="call-live-dot" aria-hidden="true"></span>
          <span>{$t('messages.callRunningHere')}</span>
          <button type="button" class="btn btn-sm" onclick={() => startRoomCall(activeRoom!.roomId, activeRoom!.name)}>
            <Icon name="video" size={14} /> {$t('messages.joinCall')}
          </button>
        </div>
      {/if}

      <div class="chat-body" bind:this={chatBody}>
        <div class="chat-earlier">
          {#if activeRoom.historyEnd === null}
            <p class="chat-start mono" tabindex="-1" bind:this={startLine}>{$t('messages.roomStart')}</p>
          {:else}
            <!-- aria-disabled, not disabled: the focus stays on the button while its request runs. -->
            <button
              type="button"
              class="btn btn-sm chat-load"
              bind:this={loadButton}
              aria-disabled={loadingHistory[activeRoom.roomId]}
              onclick={() => void loadEarlier(activeRoom.roomId)}
            >
              {$t('messages.loadEarlier')}
            </button>
          {/if}
        </div>
        {#each rows as { msg, label } (msg.eventId)}
          {@const who = senderLabel(msg.sender, msg.senderDisplayName)}
          {#if label}
            <div class="divider-label">{label}</div>
          {/if}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (-1 on a row that gets the focus handed to it; never in the tab order) -->
          <div class="msg" data-event={msg.eventId} tabindex={msg.deleted || focusRowId === msg.eventId ? -1 : undefined}>
            <div class="mav">{nameless(msg.sender) ? '?' : senderInitials(who)}</div>
            <div class="mbody">
              <div class="mhead">
                <span class="mname">{who}</span>
                {#if msg.ts}<span class="mtime mono">{fmtRoomTs(msg.ts)}</span>{/if}
              </div>
              {#if msg.deleted}
                <div class="mtext mdeleted">{$t('messages.messageDeleted')}</div>
              {:else if msg.poll}
                <PollCard
                  roomId={activeRoom.roomId}
                  eventId={msg.eventId}
                  poll={msg.poll}
                  readonly={activeRoom.archived === true}
                  refresh={(pollChanges[msg.eventId] ?? 0) + streamReopened}
                />
              {:else if msg.files?.length}
                <MessageFiles roomId={activeRoom.roomId} eventId={msg.eventId} files={msg.files} text={msg.body} />
              {:else}
                <div class="mtext">{msg.body}</div>
              {/if}
            </div>
            {#if !msg.deleted && (isRoomAdmin || (msg.own && !activeRoom.archived))}
              <button
                type="button"
                class="msg-delete"
                onclick={() => askDelete(msg.eventId)}
                aria-label={deleteLabel(who, msg.ts)}
                title={$t('messages.deleteMessage')}
              >
                <Icon name="trash" size={15} />
              </button>
            {/if}
          </div>
          {#if placeAfter.has(msg.eventId)}
            <div class="chat-gap" data-after={msg.eventId}>
              <p class="mono">{$t('messages.missingHere')}</p>
              <button
                type="button"
                class="btn btn-sm chat-load"
                aria-disabled={loadingHistory[activeRoom.roomId]}
                onclick={() => void loadEarlier(activeRoom.roomId, msg.eventId)}
              >
                {$t('messages.loadMissing')}
              </button>
            </div>
          {/if}
        {:else}
          <!-- That there is nothing is only said once the start of the room is reached. -->
          {#if !loadingHistory[activeRoom.roomId]}
            {#if activeRoom.historyEnd === null}
              <div class="chat-empty mono">{$t('messages.noMessagesRoomYet')}</div>
            {:else if historyFailed[activeRoom.roomId]}
              <div class="chat-empty mono">{$t('messages.earlierLoadFailed')}</div>
            {/if}
          {/if}
        {/each}
      </div>

      {#if activeRoom.archived}
        <div class="chat-input archived-notice mono">{$t('messages.roomArchivedReadOnly')}</div>
      {:else}
        <div class="chat-input">
          <!-- Not in an encrypted room: the server could not count there. -->
          {#if activeRoom.encrypted !== true}
            <Menu triggerLabel={$t('messages.addAttachment')} items={attachEntries} trigger={paperclipIcon} />
          {/if}
          <input
            bind:value={messageInput}
            oninput={(e) => typed(e.currentTarget.value)}
            placeholder={$t('messages.message', { name: activeRoom.name })}
            onkeydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendMessage() } }}
          />
          <button
            type="button"
            class="btn btn-sm btn-primary"
            onclick={() => void sendMessage()}
            disabled={sending || !messageInput.trim()}
            title={$t('messages.send')}
          >
            <Icon name="send" size={15} />
          </button>
        </div>
      {/if}
    {:else if linkedRoomMissing}
      <div class="chat-placeholder mono" role="status">{LINKED_ROOM_MISSING}</div>
    {:else}
      <div class="chat-placeholder mono">{$t('messages.selectRoom')}</div>
    {/if}
  </div>
  {/if}
</div>

<input type="file" hidden multiple accept={MEDIA_ACCEPT} bind:this={mediaPicker} onchange={(e) => picked(e, 'media')} />
<input type="file" hidden bind:this={filePicker} onchange={(e) => picked(e, 'file')} />
{#if attach}
  <AttachDialog {...attach} onClose={closeAttach} />
{/if}

<PollCreateDialog roomId={pollRoomId} onClose={() => (pollRoomId = null)} />

<Dialog open={pendingDelete !== null} onClose={closeDelete}>
  <DialogHeader>
    <DialogTitle>{$t('messages.deleteMessage')}</DialogTitle>
  </DialogHeader>
  <p class="text-sm text-ink-muted">{$t('messages.deleteMessageBody')}</p>
  {#if isRoomAdmin}
    <div>
      <label class="field">
        <span>{$t('messages.deleteReason')}</span>
        <input class="delete-reason" bind:value={deleteReason} maxlength="200" />
      </label>
      <p class="field-hint mono">{$t('messages.deleteReasonHint')}</p>
    </div>
  {/if}
  <!-- aria-disabled, not disabled, in all three dialogs: the focus stays on a button while its request runs. -->
  <DialogFooter class="gap-2 chat-dialog-actions">
    <Button variant="outline" class="min-h-11" aria-disabled={deletingMessage} onclick={closeDelete}>{$t('members.new.cancel')}</Button>
    <Button variant="destructive" class="min-h-11" aria-disabled={deletingMessage} onclick={() => void confirmDeleteMessage()}>{$t('members.action.delete')}</Button>
  </DialogFooter>
</Dialog>

<!-- The shared dialog: a space or Enter typed in a field stays with the field, and the focus returns on close. -->
<Dialog open={showCreateDialog} onClose={closeCreateDialog}>
  <DialogHeader>
    <div class="dialog-head">
      <DialogTitle>{$t('messages.createRoom')}</DialogTitle>
      <button type="button" class="dlg-close" onclick={closeCreateDialog} aria-label={$t('palette.hint.close')}><Icon name="x" size={16} /></button>
    </div>
  </DialogHeader>
  <div class="dialog-body">
    <label class="field">
      <span>{$t('messages.committeeInitiative')}</span>
      <select bind:value={createUnitId}>
        <option value="" disabled>{$t('messages.pleaseSelect')}</option>
        {#each creatableUnits as unit (unit.id)}
          <option value={unit.id}>{unit.name}</option>
        {/each}
      </select>
      {#if creatableUnits.length === 0}
        <span class="field-hint mono">{$t('messages.allCommitteesInitiativesAlready')}</span>
      {/if}
    </label>
    <label class="field">
      <span>{$t('messages.roomNameOptional')}</span>
      <input bind:value={createRoomName} maxlength="200" placeholder={$t('messages.otherwiseTakesNameUnit')} />
    </label>
  </div>
  <DialogFooter class="gap-2 chat-dialog-actions">
    <Button variant="outline" class="min-h-11" onclick={closeCreateDialog}>{$t('members.new.cancel')}</Button>
    <Button class="min-h-11" disabled={!createUnitId} aria-disabled={creating} onclick={() => void submitCreateRoom()}>{$t('members.new.submit')}</Button>
  </DialogFooter>
</Dialog>

<Dialog open={settingsRoomId !== null} onClose={closeSettings}>
  <DialogHeader>
    <div class="dialog-head">
      <DialogTitle>{$t('nav.settings')}</DialogTitle>
      <button type="button" class="dlg-close" onclick={closeSettings} aria-label={$t('palette.hint.close')}><Icon name="x" size={16} /></button>
    </div>
  </DialogHeader>
  <div class="dialog-body">
    <label class="field">
      <span>{$t('messages.roomName')}</span>
      <input bind:value={settingsName} maxlength="200" />
    </label>
    {#if settingsLoading}
      <div class="field-hint mono">{$t('messages.loadingRoomAssignment')}</div>
    {:else if settingsLoadError}
      <div class="field-hint settings-load-error mono">{$t('messages.roomAssignmentCouldNot')}</div>
    {/if}

    <div class="settings-actions" bind:this={settingsActions}>
      <button type="button" class="btn btn-sm btn-primary" disabled={settingsActionsDisabled || !settingsName.trim()} aria-disabled={settingsBusy} onclick={saveSettingsName}>
        {$t('settings.general.save')}
      </button>

      {#if settingsConfirm === 'archive'}
        <span class="confirm-text mono">{$t('messages.reallyArchiveCannotBe')}</span>
        <button type="button" class="btn btn-sm btn-danger" disabled={settingsActionsDisabled} aria-disabled={settingsBusy} onclick={confirmArchive}>{$t('elections.confirm')}</button>
        <button type="button" class="btn btn-sm btn-ghost" data-answer="no" onclick={() => void dropQuestion()}>{$t('members.new.cancel')}</button>
      {:else}
        <button type="button" class="btn btn-sm" data-ask="archive" disabled={settingsActionsDisabled} aria-disabled={settingsBusy} onclick={() => void askSettings('archive')}>
          {$t('messages.archive2')}
        </button>
      {/if}

      {#if isITAdmin}
        {#if settingsConfirm === 'delete'}
          <span class="confirm-text mono">{$t('messages.deletePermanentlyCannotBe')}</span>
          <button type="button" class="btn btn-sm btn-danger" disabled={settingsActionsDisabled} aria-disabled={settingsBusy} onclick={confirmDelete}>{$t('elections.confirm')}</button>
          <button type="button" class="btn btn-sm btn-ghost" data-answer="no" onclick={() => void dropQuestion()}>{$t('members.new.cancel')}</button>
        {:else}
          <button type="button" class="btn btn-sm btn-ghost" data-ask="delete" disabled={settingsActionsDisabled} aria-disabled={settingsBusy} onclick={() => void askSettings('delete')}>
            {$t('members.action.delete')}
          </button>
        {/if}
      {/if}
    </div>
  </div>
</Dialog>

<style>
  /* Chat-shell (Task 3.2) — ported from the v5 prototype (screens-v4.jsx:19-126).
     Generic primitives (.btn, .mono, .eyebrow, .divider-label) come from app.css;
     bespoke classes below resolve to design tokens so .dark auto-switches. */
  .chat-shell {
    display: grid;
    grid-template-columns: 264px 1fr;
    flex: 1;
    min-height: 0;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    overflow: hidden;
    background: var(--surface);
  }

  /* Phone width: one screen at a time (the markup renders only one of the two). */
  .chat-shell.narrow {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
  }
  .chat-shell.narrow .room-list {
    border-right: 0;
  }
  .chat-back {
    flex-shrink: 0;
    min-width: 40px;
    min-height: 40px;
    margin-left: -6px;
  }
  .chat-shell.narrow .chat-head {
    padding: 10px 12px;
    gap: 8px;
  }
  .chat-shell.narrow .chat-head-text {
    flex: 1 1 8rem;
  }
  .chat-shell.narrow .chat-body {
    padding: 12px;
  }
  .chat-shell.narrow .chat-input {
    padding: 10px 12px;
  }

  .room-list {
    border-right: 1px solid var(--border);
    background: var(--surface-2);
    overflow-y: auto;
    min-height: 0;
  }
  .room-list-head {
    padding: 14px 16px 10px;
    border-bottom: 1px solid var(--border);
  }
  .room-list-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 6px;
    flex-wrap: wrap;
  }
  .room-list-title {
    font-size: 16px;
    font-weight: 600;
    margin: 0;
    flex: 1;
  }
  .sync-state {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 10px;
    color: var(--ink-muted);
  }
  .sync-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ink-faint);
  }
  .sync-dot.live {
    background: var(--pine);
  }
  .sync-dot.err {
    background: var(--rust);
  }
  .room-list-sub {
    font-size: 10.5px;
    color: var(--ink-muted);
    margin-top: 4px;
  }

  .room-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    text-align: left;
    padding: 10px 14px;
    border: 0;
    border-bottom: 1px solid var(--border);
    background: transparent;
    cursor: pointer;
    color: inherit;
  }
  .room-item:hover {
    background: var(--surface);
  }
  .room-item.active {
    background: var(--accent-soft);
  }
  .room-item.archived {
    opacity: 0.75;
  }
  .archiv-section {
    border-top: 1px solid var(--border);
    margin-top: 4px;
  }
  .archiv-head {
    padding: 8px 14px 4px;
    font-size: 10.5px;
    color: var(--ink-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .ravatar {
    width: 34px;
    height: 34px;
    flex-shrink: 0;
    border-radius: var(--r-sm);
    display: grid;
    place-items: center;
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
    background: oklch(94% 0.04 var(--c-hue, 252));
    color: oklch(38% 0.11 var(--c-hue, 252));
  }
  :global(.dark) .ravatar {
    background: oklch(28% 0.06 var(--c-hue, 252));
    color: oklch(82% 0.10 var(--c-hue, 252));
  }
  .r-meta {
    flex: 1;
    min-width: 0;
  }
  .r-top {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .r-name {
    font-size: 13.5px;
    font-weight: 500;
    color: var(--ink);
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .r-time {
    font-size: 10px;
    color: var(--ink-faint);
    flex-shrink: 0;
  }
  .r-preview {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 2px;
  }
  .r-members {
    font-size: 10px;
    color: var(--ink-faint);
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .unread {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 100px;
    background: var(--accent);
    /* #343 R5: `--on-accent` already resolves to dark ink in dark mode, so the
       hand-rolled `:global(.dark)` override this replaced is now dead. */
    color: var(--on-accent);
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 600;
  }
  .room-empty {
    padding: 16px;
    font-size: 11.5px;
    color: var(--ink-muted);
  }

  .chat-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--surface);
  }
  /* The header wraps instead of squeezing: in a narrow column (a small desktop window next to the sidebar
     and the room list) the title block keeps at least 10rem and the actions drop under it, together. */
  .chat-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 12px 18px;
    border-bottom: 1px solid var(--border);
  }
  .chat-head-text {
    flex: 1 1 10rem;
    min-width: 0;
  }
  .chat-head-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }
  .chat-head-actions:empty {
    display: none;
  }
  .chat-head-name {
    font-size: 15px;
    font-weight: 600;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chat-head-sub {
    font-size: 11.5px;
    color: var(--ink-muted);
    margin-top: 2px;
  }
  .call-live {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    padding: 5px 10px;
    border-radius: var(--r-sm);
    background: var(--pine-soft);
    color: var(--pine-ink);
  }
  .call-notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 10px;
    padding: 8px 18px;
    background: var(--pine-soft);
    color: var(--pine-ink);
    border-bottom: 1px solid var(--border);
    font-size: 13px;
  }
  .call-notice .btn {
    margin-left: auto;
    min-height: 32px;
  }
  .call-live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--pine);
    animation: chat-pulse 1.6s infinite;
  }
  @keyframes chat-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }

  .chat-body {
    flex: 1;
    overflow-y: auto;
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-height: 0;
  }
  .chat-earlier {
    display: flex;
    justify-content: center;
  }
  .chat-load {
    min-height: 44px;
  }
  .chat-load[aria-disabled='true'] {
    opacity: 0.5;
    cursor: progress;
  }
  .chat-gap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .chat-gap p {
    margin: 0;
    font-size: 11.5px;
    color: var(--ink-muted);
  }
  .chat-start {
    margin: 0;
    font-size: 11.5px;
    color: var(--ink-muted);
  }
  .msg {
    display: flex;
    gap: 10px;
    align-items: flex-start;
  }
  .msg:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .mav {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-family: var(--font-mono);
    font-size: 10px;
    background: var(--surface-2);
    color: var(--ink-muted);
  }
  .mbody {
    min-width: 0;
    flex: 1;
  }
  .mhead {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .mname {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mtime {
    font-size: 10px;
    color: var(--ink-faint);
    flex-shrink: 0;
  }
  .mtext {
    font-size: 13.5px;
    color: var(--ink-2);
    margin-top: 2px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .mdeleted {
    color: var(--ink-muted);
    font-style: italic;
  }
  /* Always visible (no hover reveal): a 44 px target for touch and keyboard. */
  .msg-delete {
    flex-shrink: 0;
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--ink-muted);
    cursor: pointer;
  }
  .msg-delete:hover {
    background: var(--surface-2);
    color: var(--rust-ink, var(--rust));
  }
  .msg-delete:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .delete-reason {
    min-height: 44px;
  }
  .chat-empty,
  .chat-placeholder {
    color: var(--ink-muted);
    font-size: 12.5px;
  }
  .chat-placeholder {
    flex: 1;
    display: grid;
    place-items: center;
  }

  .chat-input {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 16px;
    border-top: 1px solid var(--border);
  }
  .chat-input.archived-notice {
    color: var(--ink-muted);
    font-size: 12px;
    justify-content: center;
  }
  .chat-input input {
    flex: 1;
    min-width: 0;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-sm);
    background: var(--surface);
    color: var(--ink);
    padding: 8px 12px;
    font-size: 13.5px;
    font-family: inherit;
  }
  .chat-input input:focus {
    outline: none;
    border-color: var(--accent);
  }

  /* The rows of the create-room and settings dialogs. */
  .dialog-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .dialog-body {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .field span {
    font-size: 11px;
    color: var(--ink-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .field input,
  .field select {
    font: inherit;
    font-size: 13.5px;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--surface);
    color: var(--ink);
  }
  .field-hint {
    font-size: 11px;
    color: var(--ink-muted);
  }
  .settings-load-error {
    color: var(--rust-ink, var(--rust));
  }
  .settings-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .confirm-text {
    font-size: 11.5px;
    color: var(--rust-ink, var(--rust));
  }
  .btn-danger {
    color: #fff;
    background: var(--rust);
    border-color: var(--rust);
  }
  /* A button that waits for its request. The footers are the shared Dialog's buttons, hence :global. */
  .settings-actions button[aria-disabled='true'],
  :global(.chat-dialog-actions button[aria-disabled='true']) {
    opacity: 0.5;
    cursor: progress;
  }
  .dlg-close {
    background: none;
    border: none;
    cursor: pointer;
    color: var(--ink-muted);
    display: grid;
    place-items: center;
    padding: 4px;
    border-radius: var(--r-sm);
  }
  .dlg-close:hover {
    background: var(--surface-2);
    color: var(--ink);
  }
</style>
