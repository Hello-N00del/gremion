<script lang="ts">
  import PageTitle from '$lib/components/PageTitle.svelte'
  import { enhance } from '$app/forms'
  import type { ActionData, PageData } from './$types'
  import { lang, t } from '$lib/i18n'
  import { untrack } from 'svelte'
  import VisibilityChoice, { type Visibility } from '$lib/components/members/VisibilityChoice.svelte'

  let { data, form }: { data: PageData; form: ActionData } = $props()
  // The kinds are the customer's catalogue; the parent list follows the chosen kind's own allowedParentKinds,
  // the rule the server applies on submit (validateCreatePlacement).
  const kinds = $derived(data.kinds ?? [])
  let kind = $state(untrack(() => (data.kinds ?? []).find((k) => k.key === 'committee')?.key ?? data.kinds?.[0]?.key ?? ''))
  let parentId = $state('')
  // a committee starts closed; opening it is a choice
  let visibility = $state<Visibility>('committee_only')
  const kindDef = $derived(kinds.find((k) => k.key === kind))
  const parentOptions = $derived((data.parents ?? []).filter((p) => kindDef?.allowedParentKinds.includes(p.kind)))
  // WCAG 3.1.2: the placeholders are catalogue text in the person's language, but what the person types is
  // their own text (a committee name, usually German), so each field is marked English only while it is
  // empty and shows its placeholder; a lang on a filled field would also switch the spell checker.
  let nameBlank = $state(true)
  let descriptionBlank = $state(true)

  // An unknown outcome names the committee it began. The id goes back with the next submit, which then completes that committee instead of making a
  // second one; it stays until the page is left, also when a later answer does not name it again.
  const idOf = (answer: unknown): string => {
    const id = (answer as { committeeId?: unknown } | null | undefined)?.committeeId
    return typeof id === 'string' ? id : ''
  }
  let keptId = $state('')
  const committeeId = $derived(idOf(form) || keptId)
</script>

<PageTitle title={$t('members.new.title')} />

<div class="max-w-2xl mx-auto">
  <h1 class="text-2xl font-semibold mb-6" lang={$lang}>{$t('members.new.title')}</h1>

  {#if form?.error}
    <p class="text-sm text-rust mb-4">{form.error}</p>
  {/if}

  <form
    method="POST"
    use:enhance={() =>
      async ({ result, update }) => {
        if (result.type === 'failure') keptId = idOf(result.data) || keptId
        await update()
      }}
    class="space-y-4"
  >
    {#if committeeId}
      <input type="hidden" name="committeeId" value={committeeId} />
    {/if}
    <div>
      <label for="name" class="block text-sm font-medium mb-1">
        <span lang={$lang}>{$t('members.new.name')}</span> <span class="text-rust">*</span>
      </label>
      <input
        id="name"
        name="name"
        type="text"
        required
        class="w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-sm focus:outline-hidden focus:ring-2 focus:ring-accent max-sm:min-h-[var(--touch-target-min)] max-sm:text-base"
        lang={nameBlank ? $lang : undefined}
        oninput={(e) => (nameBlank = e.currentTarget.value === '')}
        placeholder={$t('members.new.name.placeholder')}
      />
    </div>

    <div>
      <label for="description" class="block text-sm font-medium mb-1" lang={$lang}>{$t('members.new.description')}</label>
      <textarea
        id="description"
        name="description"
        rows="3"
        class="w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-sm focus:outline-hidden focus:ring-2 focus:ring-accent max-sm:min-h-[var(--touch-target-min)] max-sm:text-base"
        lang={descriptionBlank ? $lang : undefined}
        oninput={(e) => (descriptionBlank = e.currentTarget.value === '')}
        placeholder={$t('members.new.description.placeholder')}
      ></textarea>
    </div>

    <div class="space-y-1">
      <label for="kind" class="block text-xs font-medium">{$t('members.type2')}</label>
      <select
        id="kind"
        name="kind"
        bind:value={kind}
        onchange={() => (parentId = '')}
        class="w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-sm max-sm:min-h-[var(--touch-target-min)] max-sm:text-base"
      >
        {#each kinds as k (k.key)}
          <option value={k.key}>{k.label}</option>
        {/each}
      </select>
    </div>

    <div class="space-y-1">
      <label for="kindLabel" class="block text-xs font-medium">{$t('members.nameTypeOptional')}</label>
      <input
        id="kindLabel"
        name="kindLabel"
        type="text"
        maxlength="40"
        list="kind-label-options"
        autocomplete="off"
        aria-describedby="kindLabel-hint"
        class="w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-sm max-sm:min-h-[var(--touch-target-min)] max-sm:text-base"
      />
      <datalist id="kind-label-options">
        {#each data.kindLabels ?? [] as label (label)}
          <option value={label}></option>
        {/each}
      </datalist>
      <p id="kindLabel-hint" class="text-xs text-ink-muted">{$t('members.replacesTypeListsOverviews')}</p>
    </div>

    {#if kindDef && kindDef.allowedParentKinds.length > 0}
      <div class="space-y-1">
        <label for="parentId" class="block text-xs font-medium">
          {kindDef.canBeRoot ? $t('members.parentUnitOptional') : $t('members.parentUnit')}
        </label>
        <select
          id="parentId"
          name="parentId"
          bind:value={parentId}
          required={!kindDef.canBeRoot}
          class="w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-sm max-sm:min-h-[var(--touch-target-min)] max-sm:text-base"
        >
          {#if kindDef.canBeRoot}
            <option value="">{$t('members.none')}</option>
          {:else}
            <option value="" disabled>{$t('members.pleaseSelect')}</option>
          {/if}
          {#each parentOptions as p (p.id)}
            <option value={p.id}>{p.name}</option>
          {/each}
        </select>
      </div>
    {/if}

    <VisibilityChoice id="new-committee-visibility" bind:value={visibility} />

    <label class="flex items-center gap-2 text-sm max-sm:min-h-[var(--touch-target-min)]">
      <input type="checkbox" name="wantsMatrixRoom" aria-label={$t('members.createChatRoom')} checked />
      {$t('members.createChatRoom')}
    </label>
    <label class="flex items-center gap-2 text-sm max-sm:min-h-[var(--touch-target-min)]">
      <input type="checkbox" name="wantsNextcloudFolder" aria-label={$t('members.createFileFolder')} checked />
      {$t('members.createFileFolder')}
    </label>

    <div class="flex gap-3 pt-2">
      <button
        type="submit"
        class="rounded-md bg-accent px-4 py-2 text-sm font-medium text-paper hover:bg-accent/90 max-sm:min-h-[var(--touch-target-min)]"
      >
        <span lang={$lang}>{$t('members.new.submit')}</span>
      </button>
    </div>
  </form>
</div>
