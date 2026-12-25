<script lang="ts">
  import { currentIntlTag } from '$lib/i18n/format'
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { enhance } from '$app/forms'
  import { Alert } from '$lib/components/ui/alert'
  import Pill from '$lib/components/pills/Pill.svelte'
  import { Button } from '$lib/components/ui/button'

  let { data }: { data: PageData } = $props()
  const e = $derived(data.election)

  let freezeDialogOpen = $state(false)
  let freezing = $state(false)
  let freezeError = $state('')

  function formatDateTime(iso: string | null): string {
    if (!iso) return '–'
    return new Date(iso).toLocaleString(currentIntlTag(), {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    })
  }
</script>

<PageTitle title={$t('elections.manageNamed', { name: e.name })} />

<div class="election-page mx-auto max-w-4xl space-y-6 p-6">
  <div class="flex items-center gap-3">
    <a href="/elections/{e.uuid}" class="min-w-0 text-sm text-ink-muted hover:underline">← {e.name}</a>
  </div>

  <!-- Header -->
  <div class="rounded-lg border bg-surface p-6">
    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0 wrap-anywhere">
        <h1 class="text-xl font-semibold">{e.name}</h1>
        <p class="text-sm text-ink-muted">{$t('elections.draftShortName')} <code>{e.shortName}</code></p>
      </div>
      <Pill tone="neutral" icon="edit">{$t('elections.draft')}</Pill>
    </div>
    <div class="mt-4 grid grid-cols-2 gap-2 text-sm">
      <div><span class="text-ink-muted">{$t('elections.start')}</span> {formatDateTime(e.votingStartsAt)}</div>
      <div><span class="text-ink-muted">{$t('elections.end')}</span> {formatDateTime(e.votingEndsAt)}</div>
    </div>
  </div>

  <!-- Voter list -->
  <section aria-labelledby="voters-heading" class="rounded-lg border bg-surface">
    <div class="px-6 pt-6 pb-0 flex items-center justify-between">
      <h2 id="voters-heading" class="text-lg font-semibold">{$t('elections.voterList')}</h2>
      <span class="text-sm text-ink-muted">{$t('elections.voters', { length: data.voters.length })}</span>
    </div>
    <div class="p-6">
      {#if data.voters.length === 0}
        <Alert>
          {$t('elections.noVotersEnteredYet')}
        </Alert>
      {:else}
        <div class="overflow-x-auto">
          <table class="table-cards w-full text-sm">
            <thead class="border-b text-left">
              <tr>
                <th class="py-2 pr-4 font-medium">{$t('members.col.name')}</th>
                <th class="py-2 font-medium">{$t('elections.loginId')}</th>
              </tr>
            </thead>
            <tbody>
              {#each data.voters as v (v.uuid)}
                <tr class="border-b last:border-0">
                  <td class="py-2 pr-4" data-label={$t('members.col.name')}>{v.name}</td>
                  <td class="py-2 font-mono text-xs text-ink-muted" data-label={$t('elections.loginId')}>{v.voter_login_id ?? '–'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </div>
  </section>

  <!-- Freeze action -->
  <section class="rounded-lg border border-rust/40 bg-surface p-6">
    <h2 class="text-lg font-semibold mb-1">{$t('elections.freezeOpenElection')}</h2>
    <p class="text-sm text-ink-muted mb-4">
      {$t('elections.step')} <strong>{$t('elections.irreversible')}</strong>{$t('elections.afterFreezingVotersCan')}
    </p>

    {#if freezeError}
      <Alert class="mb-4">{freezeError}</Alert>
    {/if}

    {#if !freezeDialogOpen}
      <Button
        variant="destructive"
        onclick={() => { freezeDialogOpen = true }}
      >
        {$t('elections.freezeOpen')}
      </Button>
    {:else}
      <div class="rounded-lg border border-rust/40 bg-rust-soft p-4 space-y-3">
        <p class="text-sm font-medium">{$t('elections.sureActionCannotBe')}</p>
        <div class="flex gap-2">
          <form
            method="POST"
            action="?/freeze"
            use:enhance={() => {
              freezing = true
              freezeError = ''
              return async ({ result, update }) => {
                freezing = false
                if (result.type === 'failure') {
                  freezeError = (result.data as { error?: string })?.error ?? $t('ballot.unknownError')
                  freezeDialogOpen = false
                } else {
                  await update()
                }
              }
            }}
          >
            <Button type="submit" variant="destructive" disabled={freezing}>
              {freezing ? $t('elections.freezing') : $t('elections.yesFreeze')}
            </Button>
          </form>
          <Button variant="outline" onclick={() => { freezeDialogOpen = false }}>{$t('members.new.cancel')}</Button>
        </div>
      </div>
    {/if}
  </section>
</div>

<style>
  /* The page takes its width from its content in the app shell: never more than the column gives. */
  .election-page { max-width: min(56rem, 100%); }
</style>
