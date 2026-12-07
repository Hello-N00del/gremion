<script lang="ts">
  import { lang, t } from '$lib/i18n'
  import type { UnavailableModuleItem } from '$lib/modules/switch-preview'

  // The modules of the catalogue that cannot run for this customer, each with its reason (the control panel gives the
  // same reasons for the same modules, from the same helper). No control: there is nothing a council could switch.
  // The text per reason code is the page's own, so it follows the language of the page.
  let { modules }: { modules: readonly UnavailableModuleItem[] } = $props()
</script>

{#if modules.length > 0}
  <section class="space-y-3" lang={$lang} data-testid="modules-unavailable-list" aria-label={$t('settings.modules.unavailable.list')}>
    <h3 class="text-sm font-semibold">{$t('settings.modules.unavailable.title')}</h3>
    <ul class="space-y-3">
      {#each modules as m (m.moduleId)}
        <li class="space-y-1 rounded-lg border border-border p-4" data-module={m.moduleId} data-unavailable={m.code}>
          <h4 class="text-sm font-semibold">{m.label}</h4>
          <p class="text-xs text-ink-muted">{$t(`settings.modules.unavailable.reason.${m.code}`)}</p>
        </li>
      {/each}
    </ul>
  </section>
{/if}
