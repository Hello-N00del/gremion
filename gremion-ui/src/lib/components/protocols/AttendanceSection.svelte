<script lang="ts">
  import { t } from '$lib/i18n'
  import AttendanceChips from './AttendanceChips.svelte'

  interface AttendanceEntry {
    id?: string
    user_id: string
    status: 'present' | 'absent' | 'excused'
    displayName?: string
  }

  // The roster arrives from the page load; the chips own the saved status and
  // hand it back through the bindings, so the quorum line below is derived from
  // what the server has persisted (a failed save never reaches the list).
  let { attendance, advisoryAttendance, isAdmin, protocolId, lockedReason = null, onQuorum }: {
    attendance: AttendanceEntry[]
    advisoryAttendance: AttendanceEntry[]
    isAdmin: boolean
    protocolId: string
    // Why the roster cannot be changed now (a submitted or published record): the chips are
    // disabled and this short text says so.
    lockedReason?: string | null
    // Told the saved attendance numbers after a saved change, so the rest of the
    // page (the decision form) judges against the roster as it is now. Never told
    // on first render or on a reseed from new load data: until a click is saved the
    // page keeps the quorum the server computed with the load.
    onQuorum?: (q: { eligibleVotingCount: number; presentVotingCount: number; quorate: boolean }) => void
  } = $props()

  // A click on a chip cycles the status; the line under the heading says so while the roster can change.
  const hintId = $props.id()
  const canCycle = $derived(isAdmin && !lockedReason)

  // `attendance` / `advisoryAttendance` seed the local lists (so the first and
  // the server render already carry the roster). SvelteKit reuses this component
  // when the route stays the same and only the load data changes (another
  // protocol of the committee, browser back/forward), so the effect below
  // re-seeds the lists whenever the incoming rosters change.
  // svelte-ignore state_referenced_locally
  let voting = $state.raw<AttendanceEntry[]>(attendance)
  // svelte-ignore state_referenced_locally
  let advisory = $state.raw<AttendanceEntry[]>(advisoryAttendance)
  $effect.pre(() => {
    voting = attendance
    advisory = advisoryAttendance
  })

  // INV-5 quorum (preset rule): a strict majority of eligible VOTING members
  // must be present. Mirrors getQuorumContext's `present*2 > eligible`; advisory
  // (non-voting) members never count. The server re-checks on publish.
  const eligible = $derived(voting.length)
  const present = $derived(voting.filter((e) => e.status === 'present').length)
  const quorate = $derived(eligible > 0 && present * 2 > eligible)

  // `voting` is the incoming list until a saved click replaces it (the chips
  // replace, never mutate), so a different reference means a real change.
  $effect(() => {
    if (voting === attendance) return
    onQuorum?.({ eligibleVotingCount: eligible, presentVotingCount: present, quorate })
  })
</script>

<section id="anwesenheit" class="space-y-2">
  <div class="flex flex-wrap items-center gap-2">
    <h3 class="font-medium">{$t('protocols.attendance')}</h3>
    <!-- (2) quorum pill — strict majority of eligible voting members present. -->
    <span
      class="rounded-full px-2 py-0.5 text-xs font-medium {quorate
        ? 'bg-green-100 text-green-800'
        : 'bg-red-100 text-red-800'}"
    >
      {quorate ? $t('protocols.quorate', { present, eligible }) : $t('protocols.notQuorate')}
    </span>
  </div>
  {#if lockedReason}
    <p class="text-xs text-ink-muted">{lockedReason}</p>
  {/if}
  {#if canCycle}
    <p id={hintId} class="text-xs text-ink-muted">{$t('protocols.attendanceCycleHint')}</p>
  {/if}
  <AttendanceChips bind:entries={voting} {isAdmin} {protocolId} {lockedReason} {hintId} />
  {#if advisory.length > 0}
    <div class="text-xs text-ink-muted pt-1">{$t('protocols.advisoryNoVotingRight')}</div>
    <AttendanceChips bind:entries={advisory} {isAdmin} {protocolId} {lockedReason} {hintId} />
  {/if}
</section>
