<!--
  Published minutes offer the dates in them for the calendar (issue 232). The
  calendar module answers the offer; this kernel component talks to it over its
  API only. It shows nothing when there is nothing to offer (module off, no right
  to take dates over, no dates), and says so with a button to try again when the
  offer could not be read. Nothing is written without the click.
-->
<script lang="ts">
  import { onMount } from 'svelte'
  import { t } from '$lib/i18n'
  import { currentIntlTag } from '$lib/i18n/format'
  import { Button } from '$lib/components/ui/button'
  import { Input } from '$lib/components/ui/input'

  interface Candidate {
    key: string
    kind: 'meeting' | 'date' | 'deadline'
    startAt: string
    endAt?: string | null
    allDay: boolean
    /** Set when the person should look first; such a date is not preselected. */
    doubt?: 'time' | 'date' | null
    location: string | null
    context: string
    added: boolean
  }
  interface Draft {
    selected: boolean
    title: string
    location: string
  }

  let { protocolId, bodyName }: { protocolId: string; bodyName: string } = $props()

  const DEFAULT_TITLES = {
    meeting: 'minutes.datesDefaultMeeting',
    date: 'minutes.datesDefaultDate',
    deadline: 'minutes.datesDefaultDeadline',
  } as const
  const DOUBTS = { time: 'minutes.datesTimeUnclear', date: 'minutes.datesMaybeNoDate' } as const

  const url = $derived(`/api/calendar/automations/minutes/protocol/${protocolId}`)
  let candidates = $state<Candidate[]>([])
  /** The protocol names more dates than the offer holds. */
  let more = $state(false)
  let drafts = $state<Record<string, Draft>>({})
  let sending = $state(false)
  let reading = $state(false)
  /** The last read of the offer failed. */
  let unread = $state(false)
  let failure = $state<string | null>(null)

  const open = $derived(candidates.filter((c) => !c.added && drafts[c.key]))
  const added = $derived(candidates.filter((c) => c.added))
  const chosen = $derived(open.filter((c) => drafts[c.key]!.selected))
  const ready = $derived(chosen.length > 0 && chosen.every((c) => drafts[c.key]!.title.trim() !== ''))

  const isCandidate = (c: unknown): c is Candidate => {
    const x = c as Partial<Candidate> | null
    return (
      typeof x?.key === 'string' &&
      typeof x.kind === 'string' &&
      x.kind in DEFAULT_TITLES &&
      typeof x.startAt === 'string' &&
      !Number.isNaN(Date.parse(x.startAt)) &&
      (x.endAt == null || (typeof x.endAt === 'string' && !Number.isNaN(Date.parse(x.endAt)))) &&
      (x.doubt == null || x.doubt === 'time' || x.doubt === 'date') &&
      typeof x.added === 'boolean'
    )
  }

  /** Reads the offer. What the person already typed stays. 403 and 404 mean there is none for them. */
  async function load() {
    try {
      const res = await fetch(url)
      if (res.status === 403 || res.status === 404) {
        unread = false
        return
      }
      const data = res.ok ? (await res.json())?.data : null
      const list: unknown = data?.candidates
      if (!Array.isArray(list) || !list.every(isCandidate)) {
        unread = true
        return
      }
      for (const c of list) {
        drafts[c.key] ??= {
          selected: !c.doubt,
          title: $t(DEFAULT_TITLES[c.kind], { body: bodyName }),
          location: c.location ?? '',
        }
      }
      candidates = list
      more = data.more === true
      unread = false
    } catch {
      unread = true
    }
  }

  async function retry() {
    reading = true
    await load()
    reading = false
  }

  async function add() {
    if (sending || !ready) return
    sending = true
    failure = null
    const sent = chosen.map((c) => c.key)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          events: sent.map((key) => ({
            key,
            title: drafts[key]!.title.trim(),
            location: drafts[key]!.location.trim() || null,
          })),
        }),
      })
      if (res.ok) {
        candidates = candidates.map((c) => (sent.includes(c.key) ? { ...c, added: true } : c))
        return
      }
      const body = await res.json().catch(() => null)
      failure = typeof body?.message === 'string' ? body.message : $t('minutes.datesFailed')
    } catch {
      failure = $t('minutes.datesFailed')
    } finally {
      sending = false
    }
    // Some dates may be in the calendar by now, or the offer changed.
    await load()
  }

  function when(c: Candidate): string {
    const clock = { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' } as const
    const text = new Date(c.startAt).toLocaleString(currentIntlTag(), {
      timeZone: 'Europe/Berlin',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      ...(c.allDay ? {} : clock),
    })
    if (c.allDay) return `${text} · ${$t('minutes.datesAllDay')}`
    return c.endAt ? `${text}–${new Date(c.endAt).toLocaleTimeString(currentIntlTag(), clock)}` : text
  }

  onMount(load)
</script>

{#if candidates.length > 0 || failure || unread}
  <section class="space-y-3 rounded-lg border px-4 py-3" aria-label={$t('minutes.datesTitle')}>
    <h3 class="font-medium">{$t('minutes.datesTitle')}</h3>

    {#if failure}
      <p role="alert" class="text-sm text-red-700">{failure}</p>
    {/if}

    {#if unread && candidates.length === 0}
      <p role="status" class="text-sm">{$t('minutes.datesLoadFailed')}</p>
      <Button size="sm" variant="outline" onclick={retry} disabled={reading}>{$t('minutes.datesRetry')}</Button>
    {/if}

    {#if open.length > 0}
      <p class="text-sm text-ink-muted">{$t('minutes.datesIntro')}</p>
      <p class="text-sm">{$t('minutes.datesVisibility')}</p>
      <ul class="space-y-2">
        {#each open as c (c.key)}
          {@const draft = drafts[c.key]!}
          <li class="space-y-2 rounded-md border p-3">
            <label for="pick-{c.key}" class="flex items-center gap-2 text-sm font-medium cursor-pointer">
              <input
                id="pick-{c.key}"
                type="checkbox"
                class="h-4 w-4"
                aria-describedby={c.doubt ? `doubt-${c.key}` : undefined}
                bind:checked={draft.selected}
              />
              {when(c)}
            </label>
            {#if c.doubt}
              <p id="doubt-{c.key}" class="text-sm text-amber-800">{$t(DOUBTS[c.doubt])}</p>
            {/if}
            <p class="text-xs text-ink-muted">{$t('minutes.datesFromMinutes', { text: c.context })}</p>
            <div class="flex flex-wrap gap-2">
              <Input
                class="min-w-64 flex-1"
                maxlength={500}
                bind:value={draft.title}
                aria-label={$t('minutes.datesEventTitle', { date: when(c) })}
              />
              <Input
                class="min-w-40 flex-1"
                maxlength={500}
                bind:value={draft.location}
                aria-label={$t('minutes.datesEventPlace', { date: when(c) })}
              />
            </div>
          </li>
        {/each}
      </ul>
      <Button size="sm" onclick={add} disabled={sending || !ready}>{$t('minutes.datesAdd')}</Button>
    {/if}

    {#if more && candidates.length > 0}
      <p class="text-sm text-ink-muted">{$t('minutes.datesMore', { count: String(candidates.length) })}</p>
    {/if}

    {#if added.length > 0}
      <div class="text-sm">
        <p class="text-ink-muted">{$t('minutes.datesAlready')}</p>
        <ul class="list-disc pl-5">
          {#each added as c (c.key)}
            <li>{when(c)}</li>
          {/each}
        </ul>
        <a class="underline" href="/calendar">{$t('minutes.datesOpenCalendar')}</a>
      </div>
    {/if}
  </section>
{/if}
