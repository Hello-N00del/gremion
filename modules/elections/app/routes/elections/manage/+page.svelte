<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { Alert } from '$lib/components/ui/alert'
  import { Button } from '$lib/components/ui/button'
  import { Dialog, DialogHeader, DialogTitle } from '$lib/components/ui/dialog'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'
  import { page } from '$app/state'
  import { resolveBrand } from '$lib/brand'

  let { data }: { data: PageData } = $props()
  let brand = $derived(resolveBrand(page.data.brand))

  // ── Quick Poll creation ──
  let pollDialogOpen = $state(false)
  let pollTitle = $state('')
  let pollDescription = $state('')
  let pollOptions: string[] = $state(['', ''])
  let pollAnonymous = $state(false)
  let pollExpireDays = $state(0)
  let pollSubmitting = $state(false)
  let pollError = $state('')
  let pollSuccess = $state('')

  function addOption() { pollOptions = [...pollOptions, ''] }
  function removeOption(i: number) {
    if (pollOptions.length <= 2) return
    pollOptions = pollOptions.filter((_, idx) => idx !== i)
  }
  function updateOption(i: number, value: string) {
    pollOptions = pollOptions.map((o, idx) => idx === i ? value : o)
  }

  async function createPoll() {
    pollSubmitting = true
    pollError = ''
    pollSuccess = ''

    const expireTs = pollExpireDays > 0
      ? Math.floor(Date.now() / 1000) + pollExpireDays * 86400
      : undefined

    try {
      const res = await fetch('/api/polls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: pollTitle,
          type: 'textPoll',
          options: pollOptions.filter(Boolean),
          anonymous: pollAnonymous,
          description: pollDescription || undefined,
          expire: expireTs,
        }),
      })

      if (!res.ok) {
        const body = await res.json()
        pollError = body.error ?? $t('elections.errorWhileCreating')
      } else {
        pollSuccess = $t('elections.pollWasCreated')
        pollDialogOpen = false
        pollTitle = ''
        pollDescription = ''
        pollOptions = ['', '']
        pollAnonymous = false
        pollExpireDays = 0
      }
    } catch {
      pollError = $t('settings.connectionError')
    } finally {
      pollSubmitting = false
    }
  }

  // ── Voter email export ──
  function downloadVoterEmails() {
    const link = document.createElement('a')
    link.href = '/api/users?export=email'
    link.download = 'voters.csv'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  // ── Tracked election UUIDs ──
  let trackedUuids = $state([...data.trackedUuids])
  let newUuid = $state('')
  let uuidError = $state('')
  let uuidSaving = $state(false)

  // A save the server refused because the config file cannot be read carries its own explanation; any other refusal reads generically.
  async function saveFailure(res: Response): Promise<string> {
    try {
      const body = await res.json()
      if (body?.code === 'CONFIG_UNREADABLE' && typeof body.error === 'string' && body.error) return body.error
    } catch {
      /* no readable body: the generic text */
    }
    return $t('elections.errorWhileSaving')
  }

  async function addTrackedUuid() {
    const trimmed = newUuid.trim()
    if (!trimmed || trackedUuids.includes(trimmed)) {
      uuidError = trimmed ? $t('elections.uuidAlreadyExists') : $t('elections.pleaseEnterUuid')
      return
    }
    uuidError = ''
    uuidSaving = true
    try {
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ elections: { tracked_uuids: [...trackedUuids, trimmed] } }),
      })
      if (res.ok) {
        trackedUuids = [...trackedUuids, trimmed]
        newUuid = ''
      } else {
        uuidError = await saveFailure(res)
      }
    } catch {
      uuidError = $t('settings.connectionError')
    } finally {
      uuidSaving = false
    }
  }

  async function removeTrackedUuid(uuid: string) {
    uuidError = ''
    uuidSaving = true
    try {
      const updated = trackedUuids.filter((u) => u !== uuid)
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ elections: { tracked_uuids: updated } }),
      })
      if (res.ok) {
        trackedUuids = updated
      } else {
        uuidError = await saveFailure(res)
      }
    } catch {
      uuidError = $t('settings.connectionError')
    } finally {
      uuidSaving = false
    }
  }
</script>

<PageTitle title={$t('elections.manageElections')} />

<div class="election-page mx-auto max-w-3xl space-y-8 p-6">
  <div class="flex items-center gap-3">
    <a href="/elections" class="text-sm text-ink-muted hover:underline">{$t('votes.votes')}</a>
  </div>

  <h1 class="text-2xl font-bold">{$t('elections.manageElectionsVotes')}</h1>

  {#if pollSuccess}
    <Alert>{pollSuccess}</Alert>
  {/if}

  <!-- Quick Poll section -->
  <div class="rounded-lg border bg-surface">
    <div class="px-6 pt-6 pb-0">
      <span class="text-lg font-semibold">{$t('votes.poll.create')}</span>
      <p class="text-sm text-ink-muted mt-1">{$t('elections.createsNextcloudPollAll')}</p>
    </div>
    <div class="p-6">
      <Button onclick={() => { pollDialogOpen = true }}>{$t('polls.createNewPoll')}</Button>
    </div>
  </div>

  <Dialog open={pollDialogOpen} onClose={() => { pollDialogOpen = false }}>
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div onkeydown={(e: KeyboardEvent) => { if (e.key !== 'Escape') e.stopPropagation() }}>
      <DialogHeader>
        <DialogTitle>{$t('elections.newPoll')}</DialogTitle>
      </DialogHeader>
      <form class="space-y-4 mt-4" onsubmit={(e) => { e.preventDefault(); createPoll() }}>
        <div class="space-y-1">
          <Label for="poll-title">{$t('elections.title')}</Label>
          <Input id="poll-title" bind:value={pollTitle} required maxlength={200} />
        </div>
        <div class="space-y-1">
          <Label for="poll-desc">{$t('members.new.description')}</Label>
          <Input id="poll-desc" bind:value={pollDescription} maxlength={1000} />
        </div>
        <div class="space-y-2">
          <Label>{$t('elections.options')}</Label>
          {#each pollOptions as option, i}
            <div class="flex gap-2">
              <Input
                value={option}
                oninput={(e: Event) => updateOption(i, (e.target as HTMLInputElement).value)}
                placeholder={$t('elections.option', { v: i + 1 })}
                required
              />
              <Button type="button" variant="ghost" size="sm"
                onclick={() => removeOption(i)}
                disabled={pollOptions.length <= 2}
                aria-label={$t('elections.removeOption')}
              >✕</Button>
            </div>
          {/each}
          <Button type="button" variant="outline" size="sm" onclick={addOption}>{$t('elections.addOption')}</Button>
        </div>
        <div class="flex items-center gap-2">
          <input type="checkbox" id="poll-anon" bind:checked={pollAnonymous} class="h-4 w-4" />
          <Label for="poll-anon">{$t('elections.anonymousVote')}</Label>
        </div>
        <div class="space-y-1">
          <Label for="poll-expire">{$t('elections.expiresDays0No')}</Label>
          <Input id="poll-expire" type="number" inputmode="numeric" min={0} max={365} bind:value={pollExpireDays} />
        </div>
        {#if pollError}
          <p class="text-sm text-rust">{pollError}</p>
        {/if}
        <Button type="submit" disabled={pollSubmitting} class="w-full">
          {pollSubmitting ? $t('elections.creating') : $t('elections.createPoll')}
        </Button>
      </form>
    </div>
  </Dialog>

  <!-- Secret election section -->
  <div class="rounded-lg border bg-surface">
    <div class="px-6 pt-6 pb-0">
      <span class="text-lg font-semibold">{$t('elections.secretElectionHelios')}</span>
      <p class="text-sm text-ink-muted mt-1">
        {$t('elections.secretElectionsCreatedManaged', { product: brand.product })}
      </p>
    </div>
    <div class="p-6 space-y-4">
      <div class="flex flex-wrap gap-3">
        <Button href={data.heliosAdminUrl} target="_blank" rel="noopener noreferrer" variant="outline">
          {$t('elections.createElectionHelios')}
        </Button>
        <Button variant="outline" onclick={downloadVoterEmails}>
          {$t('elections.exportVoterEmailsCsv')}
        </Button>
      </div>
      <p class="text-xs text-ink-muted">
        {$t('elections.csvFileContainsAll')}
      </p>
    </div>
  </div>

  <!-- Tracked election UUIDs -->
  <div class="rounded-lg border bg-surface">
    <div class="px-6 pt-6 pb-0">
      <span class="text-lg font-semibold">{$t('elections.trackedElectionsUuidList')}</span>
      <p class="text-sm text-ink-muted mt-1">
        {$t('elections.addHeliosElectionUuids')}
      </p>
    </div>
    <div class="p-6 space-y-4">
      {#if trackedUuids.length > 0}
        <ul class="space-y-2" role="list">
          {#each trackedUuids as uuid (uuid)}
            <li class="flex items-center justify-between gap-2 rounded border px-3 py-2">
              <code class="text-xs font-mono">{uuid}</code>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={uuidSaving}
                onclick={() => removeTrackedUuid(uuid)}
                aria-label={$t('elections.removeUuid')}
              >{$t('members.action.remove')}</Button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="text-sm text-ink-muted">{$t('elections.noElectionsTracked')}</p>
      {/if}

      <div class="flex gap-2">
        <Input
          bind:value={newUuid}
          placeholder={$t('elections.heliosUuidEG')}
          aria-label={$t('elections.heliosElectionUuid')}
          onkeydown={(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); addTrackedUuid() } }}
        />
        <Button type="button" onclick={addTrackedUuid} disabled={uuidSaving}>{$t('elections.add')}</Button>
      </div>
      {#if uuidError}
        <p class="text-sm text-rust">{uuidError}</p>
      {/if}
    </div>
  </div>
</div>

<style>
  /* The page takes its width from its content in the app shell: never more than the column gives. */
  .election-page { max-width: min(48rem, 100%); }
</style>
