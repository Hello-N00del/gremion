<script lang="ts">
  import { lang, t } from '$lib/i18n'
  import Pill from '$lib/components/pills/Pill.svelte'
  import { Button } from '$lib/components/ui/button'
  import { BUTTON } from './member-answers'
  import { dayOf, termState, type TermState } from './term-state'

  let {
    startsOn = null,
    plannedEndOn = null,
    endedOn = null,
    graceDays,
    live,
    closed,
    onEndNow,
    name = '',
  }: {
    startsOn?: string | Date | null
    plannedEndOn?: string | Date | null
    endedOn?: string | Date | null
    graceDays: number
    live?: boolean
    closed?: boolean
    /** Given to a person who may end the term: a term in grace then offers it. */
    onEndNow?: () => void
    /** Names the term for the button. */
    name?: string
  } = $props()

  const state = $derived(termState({ startsOn, plannedEndOn, endedOn, graceDays, live, closed }))
  // never by colour alone: each state has its word and its own sign
  const LOOK: Record<TermState, { tone: 'neutral' | 'success' | 'warn'; icon: string }> = {
    pending: { tone: 'neutral', icon: 'calendar' },
    active: { tone: 'success', icon: 'check' },
    grace: { tone: 'warn', icon: 'clock' },
    ended: { tone: 'neutral', icon: 'x' },
  }
  const day = $derived(dayOf(startsOn))
</script>

<span class="inline-flex flex-wrap items-center gap-2" lang={$lang} data-term-state={state}>
  <Pill tone={LOOK[state].tone} icon={LOOK[state].icon} title={state === 'pending' && day ? $t('members.admin.detail.term.from', { date: day.split('-').reverse().join('.') }) : undefined}>
    {$t(`members.admin.detail.term.${state}`)}
  </Pill>
  {#if state === 'grace' && onEndNow}
    <Button variant="outline" class={BUTTON} onclick={onEndNow} aria-label={name ? $t('members.admin.detail.term.end_now_of', { name }) : undefined}>
      {$t('members.admin.detail.term.end_now')}
    </Button>
  {/if}
</span>
