<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { Alert } from '$lib/components/ui/alert'
  import Pill from '$lib/components/pills/Pill.svelte'
  import { Button } from '$lib/components/ui/button'
  import { voteCount } from '$lib/components/polls/count'
  import { goto, invalidateAll } from '$app/navigation'
  import { deleteRequest } from '$lib/auth/sign-in-again'

  let { data }: { data: PageData } = $props()

  let selectedOptionId = $state<number | null>(null)
  let submitting = $state(false)
  let voted = $state(data.poll.currentUserStatus.countVotes > 0)
  let errorMsg = $state('')
  // Shown next to the options when "Abstimmen" is pressed with nothing chosen.
  let choiceMsg = $state('')

  let poll = $derived(data.poll)
  let canManage = $derived(data.canManage === true)
  // Which of the two management actions waits for its confirmation, and the one that is running.
  let confirming = $state<'close' | 'delete' | null>(null)
  let managing = $state(false)
  let manageMsg = $state('')
  // Set the moment the server confirms the close, so the page says "Beendet" at once; the reload that follows
  // refreshes the rest, but its answer never turns the page back to running. Keyed by poll id: the page component
  // is reused when the next poll opens, and that one must not inherit the flag.
  let closedPollId = $state<number | null>(null)
  let closed = $derived(poll.status.expired || closedPollId === poll.id)
  let isLocked = $derived(closed || poll.currentUserStatus.isLocked || voted)

  async function manage(action: 'close' | 'delete') {
    const pollId = poll.id
    managing = true
    manageMsg = ''
    try {
      const res =
        action === 'close'
          ? await fetch(`/api/polls/${pollId}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ closed: true }),
            })
          : await deleteRequest(`/api/polls/${pollId}`)
      if (!res) return
      if (res.ok) {
        confirming = null
        if (action === 'close') closedPollId = pollId
        if (action === 'delete') await goto('/votes', { invalidateAll: true })
        else await invalidateAll()
        return
      }
      const what = action === 'close' ? $t('votes.ended2') : $t('votes.deleted')
      manageMsg =
        action === 'delete' && res.status === 409
          ? $t('votes.pollBelongsMinutesCannot')
          : res.status === 403
            ? $t('votes.doNotHavePermission', { what })
            : res.status === 404
              ? $t('votes.pollNoLongerExists')
              : $t('votes.pollWasNotPlease', { what })
    } catch {
      manageMsg = $t('votes.connectionErrorPollWas', { what: action === 'close' ? $t('votes.ended2') : $t('votes.deleted') })
    } finally {
      managing = false
    }
  }

  async function submitVote() {
    if (isLocked) return
    if (selectedOptionId === null) {
      choiceMsg = $t('votes.pleaseChooseOption')
      return
    }
    submitting = true
    errorMsg = ''

    try {
      const res = await fetch(`/api/polls/${poll.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ optionId: selectedOptionId }),
      })
      if (!res.ok) {
        const body = await res.json()
        errorMsg = body.error ?? $t('votes.errorWhileVoting')
      } else {
        voted = true
        // Reload to get updated tallies
        window.location.reload()
      }
    } catch {
      errorMsg = $t('members.connectionErrorPleaseTry')
    } finally {
      submitting = false
    }
  }
</script>

<PageTitle title={poll.configuration.title} />

<div class="poll-page mx-auto max-w-2xl space-y-6 p-6">
  <div class="flex items-center gap-3">
    <a href="/votes" class="text-sm text-ink-muted hover:underline">{$t('votes.votes')}</a>
  </div>

  <div class="rounded-lg border border-border bg-surface">
    <!-- Padding is inline on purpose: this page is copied into the app from the module, and the
         stylesheet scan skips that copy, so px-6/pb-0 were never generated and the title sat on
         the card border. -->
    <div data-testid="poll-card-head" style="padding: 1.5rem 1.5rem 0">
      <div class="flex items-start justify-between gap-2">
        <span class="min-w-0 text-lg font-semibold">{poll.configuration.title}</span>
        <div class="flex gap-1 shrink-0">
          {#if closed}
            <Pill tone="neutral" icon="clock">{$t('votes.ended')}</Pill>
          {:else if voted}
            <Pill tone="success">{$t('votes.voted')}</Pill>
          {:else}
            <Pill tone="warn">{$t('votes.open')}</Pill>
          {/if}
          {#if poll.configuration.anonymous}
            <Pill>{$t('polls.anonymous')}</Pill>
          {/if}
        </div>
      </div>
      {#if poll.configuration.description}
        <p class="text-sm text-ink-muted mt-1">{poll.configuration.description}</p>
      {/if}
    </div>

    <div class="space-y-4" style="padding: 1.5rem">
      {#if errorMsg}
        <Alert variant="destructive">{errorMsg}</Alert>
      {/if}

      <fieldset
        class="min-w-0"
        disabled={isLocked}
        aria-describedby={choiceMsg ? 'poll-choice-msg' : undefined}
      >
        <legend class="sr-only">{$t('votes.votingOptions')}</legend>
        <ul class="space-y-2" role="list">
          {#each poll.options ?? [] as option (option.id)}
            <li>
              <label
                class="flex items-center gap-3 rounded-md border p-3 cursor-pointer hover:bg-surface-2/50 has-checked:border-accent has-checked:bg-accent/5 transition-colors"
                class:opacity-60={isLocked}
              >
                <input
                  type="radio"
                  name="vote"
                  value={option.id}
                  bind:group={selectedOptionId}
                  disabled={isLocked}
                  aria-labelledby={`poll-option-${option.id}`}
                  onchange={() => (choiceMsg = '')}
                  class="h-4 w-4 accent-accent"
                />
                <span id={`poll-option-${option.id}`} class="min-w-0 flex-1 text-sm">{option.text}</span>
                {#if voted}
                  <span class="text-sm text-ink-muted">{voteCount(option.votes.count)}</span>
                {/if}
              </label>
            </li>
          {/each}
        </ul>
        {#if choiceMsg}
          <p id="poll-choice-msg" role="alert" class="mt-2 text-sm text-rust">{choiceMsg}</p>
        {/if}
      </fieldset>

      {#if !isLocked}
        <Button
          onclick={submitVote}
          disabled={submitting}
          class="w-full"
        >
          {submitting ? $t('votes.voting') : $t('votes.submit')}
        </Button>
      {:else if closed}
        <p class="text-sm text-center text-ink-muted">{$t('votes.pollHasEnded')}</p>
      {:else if voted}
        <p class="text-sm text-center text-ink-muted">{$t('votes.haveAlreadyVoted')}</p>
      {/if}

      {#if canManage}
        <div data-testid="poll-manage" style="border-top: 1px solid var(--border); padding-top: 1rem; display: flex; flex-direction: column; gap: 0.75rem">
          {#if manageMsg}
            <Alert variant="destructive">{manageMsg}</Alert>
          {/if}
          {#if confirming === 'close'}
            <p class="text-sm text-ink-muted">{$t('votes.pollWillBeEnded')}</p>
            <div style="display: flex; gap: 0.5rem; flex-wrap: wrap">
              <Button size="sm" disabled={managing} onclick={() => manage('close')}>{$t('votes.endNow')}</Button>
              <Button size="sm" variant="outline" onclick={() => (confirming = null)}>{$t('members.new.cancel')}</Button>
            </div>
          {:else if confirming === 'delete'}
            <p class="text-sm text-ink-muted">{$t('votes.pollDeletedPermanentlyTogether')}</p>
            <div style="display: flex; gap: 0.5rem; flex-wrap: wrap">
              <Button size="sm" variant="destructive" disabled={managing} onclick={() => manage('delete')}>{$t('protocols.deletePermanently')}</Button>
              <Button size="sm" variant="outline" onclick={() => (confirming = null)}>{$t('members.new.cancel')}</Button>
            </div>
          {:else}
            <div style="display: flex; gap: 0.5rem; flex-wrap: wrap">
              {#if !closed}
                <Button size="sm" variant="outline" onclick={() => (confirming = 'close')}>{$t('votes.endPoll')}</Button>
              {/if}
              <Button size="sm" variant="outline" onclick={() => (confirming = 'delete')}>{$t('votes.deletePoll')}</Button>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  /* The page takes its width from its content in the app shell: never more than the column gives. */
  .poll-page { max-width: min(42rem, 100%); }
</style>
