<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import { invalidateAll } from '$app/navigation'
  import type { PageData } from './$types'
  import { deleteRequest } from '$lib/auth/sign-in-again'

  let { data }: { data: PageData } = $props()

  let newListName = $state('')
  let error = $state('')

  async function createList(e: SubmitEvent) {
    e.preventDefault()
    if (!newListName.trim()) return
    const res = await fetch('/api/newsletter/lists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newListName.trim() }),
    })
    const json = await res.json()
    if (json.success) { newListName = ''; await invalidateAll() }
    else error = json.error ?? $t('elections.errorWhileCreating')
  }

  async function deleteList(id: number) {
    if (!confirm($t('content.reallyDeleteDistributionList'))) return
    error = ''
    const res = await deleteRequest(`/api/newsletter/lists/${id}`)
    if (!res) return
    if (res.ok) await invalidateAll()
    else error = $t('content.listCouldNotBe')
  }
</script>

<PageTitle title={$t('content.distributionLists')} />

<div class="list-page p-6 max-w-3xl mx-auto">
  <div class="flex items-center gap-3 mb-1">
    <a href="/newsletter" class="text-sm text-ink-muted hover:underline">{$t('content.newsletter')}</a>
  </div>
  <h1 class="text-2xl font-semibold mb-6">{$t('content.distributionLists')}</h1>

  {#if error}
    <div class="rounded-md border border-rust bg-rust-soft p-3 mb-4 text-sm text-rust-ink">{error}</div>
  {/if}

  <form class="flex gap-2 mb-6" onsubmit={createList}>
    <input type="text" bind:value={newListName} placeholder={$t('content.nameNewList')} class="flex-1 rounded-md border px-3 py-2 text-sm" />
    <button type="submit" class="rounded-md bg-accent text-paper px-4 py-2 text-sm font-medium hover:bg-accent/90">
      {$t('members.new.submit')}
    </button>
  </form>

  {#if data.lists.length === 0}
    <p class="text-ink-muted text-sm">{$t('content.noDistributionListsYet2')}</p>
  {:else}
    <div class="rounded-md border divide-y">
      {#each data.lists as list}
        <div class="flex items-center justify-between p-3">
          <a href="/newsletter/lists/{list.id}" class="min-w-0 font-medium text-sm hover:underline">{list.name}</a>
          <button onclick={() => deleteList(list.id)} class="text-sm text-rust hover:underline">{$t('members.action.delete')}</button>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  /* The page takes its width from its content in the app shell: never more than the column gives. */
  .list-page { max-width: min(48rem, 100%); }
  /* The larger touch text (app.css, #219), or a window zoomed as narrow as a phone, must not push the button off the
     screen: the field gives way. A style rule, not a utility class: in the browser tests Tailwind generated no class
     that only a module file uses. */
  @media (pointer: coarse), (max-width: 439.98px) {
    form input { min-width: 0; }
  }
</style>
