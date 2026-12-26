<script lang="ts" module>
  export type Visibility = 'all_members' | 'committee_only'
</script>

<script lang="ts">
  import { lang, t } from '$lib/i18n'

  // Who may see a committee: the same choice where one is made and where one is edited. Plain radios, so a
  // form sends the choice without JavaScript. What the two mean is the rule in server/governance/visibility.ts
  // and, for the portal, the queries of gremion-public.
  let {
    id,
    value = $bindable(),
    disabled = false,
  }: {
    /** prefix of the element ids */
    id: string
    value: Visibility
    disabled?: boolean
  } = $props()

  const CHOICES = [
    { key: 'committee_only', label: 'members.visibility.closed', line: 'members.visibility.closed.line' },
    { key: 'all_members', label: 'members.visibility.public', line: 'members.visibility.public.line' },
  ] as const
</script>

<fieldset class="flex min-w-0 flex-col gap-2" {disabled} lang={$lang}>
  <legend class="mb-1 text-sm font-medium">{$t('members.visibility.title')}</legend>
  {#each CHOICES as choice (choice.key)}
    <div class="flex flex-col">
      <label class="flex items-center gap-2 text-sm max-sm:min-h-[var(--touch-target-min)]">
        <input type="radio" name="visibility" value={choice.key} bind:group={value} aria-describedby={`${id}-${choice.key}`} />
        {$t(choice.label)}
      </label>
      <p id={`${id}-${choice.key}`} class="pl-6 text-xs text-ink-muted">{$t(choice.line)}</p>
    </div>
  {/each}
  <p class="text-xs text-ink-muted">{$t('members.visibility.name_stays')}</p>
</fieldset>
