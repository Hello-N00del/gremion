<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import { invalidateAll } from '$app/navigation'
  import type { PageData } from './$types'
  import { deleteRequest } from '$lib/auth/sign-in-again'

  let { data }: { data: PageData } = $props()

  // How a member was added: typed in or imported.
  const sourceLabel = (source: string): string => (source === 'csv' ? 'CSV' : $t('content.sourceManual'))

  let csvFile = $state<File | null>(null)
  let manualEmail = $state('')
  let manualName = $state('')
  let importResult = $state('')
  let error = $state('')

  async function importCsv() {
    if (!csvFile) return
    const text = await csvFile.text()
    const res = await fetch(`/api/newsletter/lists/${data.list.id}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv' },
      body: text,
    })
    const json = await res.json()
    if (json.success) {
      importResult = $t('content.importedSkipped', { imported: json.data.imported, skipped: json.data.skipped })
      csvFile = null
      await invalidateAll()
    } else {
      error = json.error ?? $t('content.errorDuringImport')
    }
  }

  async function addManual(e: SubmitEvent) {
    e.preventDefault()
    if (!manualEmail.trim()) return
    const res = await fetch(`/api/newsletter/lists/${data.list.id}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: manualEmail.trim(), name: manualName.trim() || undefined }),
    })
    const json = await res.json()
    if (json.success) { manualEmail = ''; manualName = ''; await invalidateAll() }
    else error = json.error ?? $t('content.errorWhileAdding')
  }

  async function removeMember(memberId: number) {
    const res = await deleteRequest(`/api/newsletter/lists/${data.list.id}/members/${memberId}`)
    if (!res) return
    if (res.ok) await invalidateAll()
  }
</script>

<PageTitle title={data.list.name} />

<div class="list-page p-6 max-w-3xl mx-auto">
  <div class="flex items-center gap-3 mb-1">
    <a href="/newsletter/lists" class="text-sm text-ink-muted hover:underline">{$t('content.distributionLists2')}</a>
  </div>
  <h1 class="text-2xl font-semibold mb-6">{data.list.name}</h1>

  {#if error}
    <div class="rounded-md border border-rust bg-rust-soft p-3 mb-4 text-sm text-rust-ink">{error}</div>
  {/if}
  {#if importResult}
    <div class="rounded-md border border-green-600 bg-green-50 p-3 mb-4 text-sm text-green-800">{importResult}</div>
  {/if}

  <div class="space-y-6">
    <!-- CSV Import -->
    <div class="rounded-md border p-4">
      <h2 class="font-medium mb-3">{$t('content.importCsv')}</h2>
      <p class="text-xs text-ink-muted mb-3">{$t('content.formatFirstLineAs')} <code>{$t('content.email')}</code> {$t('content.optionally')} <code>{$t('content.name')}</code>.</p>
      <input type="file" accept=".csv,text/csv"
        onchange={(e) => { csvFile = (e.target as HTMLInputElement).files?.[0] ?? null }}
        class="text-sm mb-2 max-w-full" />
      <button onclick={importCsv} disabled={!csvFile} class="rounded-md bg-accent text-paper px-4 py-2 text-sm font-medium hover:bg-accent/90 disabled:opacity-50">
        {$t('content.import')}
      </button>
    </div>

    <!-- Manual add -->
    <div class="rounded-md border p-4">
      <h2 class="font-medium mb-3">{$t('content.addManually')}</h2>
      <form class="flex gap-2" onsubmit={addManual}>
        <input type="email" bind:value={manualEmail} placeholder={$t('settings.tab.email')} class="flex-1 rounded-md border px-3 py-2 text-sm" />
        <input type="text" bind:value={manualName} placeholder={$t('content.nameOptional')} class="flex-1 rounded-md border px-3 py-2 text-sm" />
        <button type="submit" class="rounded-md bg-accent text-paper px-4 py-2 text-sm font-medium hover:bg-accent/90">
          {$t('elections.add')}
        </button>
      </form>
    </div>

    <!-- Member list -->
    <div>
      <h2 class="font-medium mb-3">{data.members.length === 1 ? $t('news.memberCountOne', { count: 1 }) : $t('news.memberCountMany', { count: data.members.length })}</h2>
      {#if data.members.length === 0}
        <p class="text-sm text-ink-muted">{$t('members.empty.members')}</p>
      {:else}
        <div class="rounded-md border divide-y">
          {#each data.members as member}
            <div class="flex items-center justify-between p-3 text-sm">
              <div class="min-w-0">
                <span class="font-medium">{member.email}</span>
                {#if member.name}<span class="text-ink-muted ml-2">{member.name}</span>{/if}
                <span class="ml-2 text-xs text-ink-muted">({sourceLabel(member.source)})</span>
              </div>
              <button onclick={() => removeMember(member.id)} class="text-rust hover:underline text-xs">{$t('members.action.remove')}</button>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  /* The page takes its width from its content in the app shell: never more than the column gives. */
  .list-page { max-width: min(48rem, 100%); }
  /* A field's natural width depends on the fonts of the machine that draws it: the two fields give way, so that in one
     line the button stays inside the row. */
  form input { min-width: 0; }
  /* The larger touch text (app.css, #219), or a window too narrow for two fields and a button in one line, must not
     push the button off the screen: the row wraps, so both fields keep a usable width. A style rule, not a utility
     class, as in the create row one level up. */
  @media (pointer: coarse), (max-width: 639.98px) {
    form { flex-wrap: wrap; }
    form input { flex-basis: 12em; }
  }
</style>
