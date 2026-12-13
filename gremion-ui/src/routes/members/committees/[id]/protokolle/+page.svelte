<script lang="ts">
  import { currentIntlTag } from '$lib/i18n/format'
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { Button } from '$lib/components/ui/button'
  import Pill from '$lib/components/pills/Pill.svelte'
  import { hasRole, Role } from '$lib/auth'
  import { page } from '$app/stores'
  import { protocolStatusView } from '$lib/governance/protocol-status'

  let { data }: { data: PageData } = $props()

  const user = $derived($page.data.user)
  const isAdmin = $derived(user && hasRole(user.roles, Role.CouncilAdmin))
</script>

<PageTitle title={$t('members.minutes3', { name: data.committee.name })} />

<div class="space-y-4">
  <div class="flex items-center justify-between">
    <h2 class="text-xl font-semibold">{$t('palette.section.minutes')}</h2>
    {#if isAdmin}
      <Button href="protokolle/new">{$t('members.newMinutes')}</Button>
    {/if}
  </div>

  {#if data.protocols.length === 0}
    <p class="text-ink-muted text-sm">{$t('members.noMinutesYet')}</p>
  {:else}
    <div class="divide-y rounded-md border">
      {#each data.protocols as protocol}
        {@const view = protocolStatusView(protocol.status)}
        <a href="protokolle/{protocol.id}" class="flex items-center justify-between px-4 py-3 hover:bg-surface-2 transition-colors">
          <div>
            <div class="font-medium">{protocol.title}</div>
            <div class="text-ink-muted text-sm">
              {new Date(protocol.meeting_date).toLocaleDateString(currentIntlTag())}
              {#if protocol.location} · {protocol.location}{/if}
            </div>
            {#if protocol.status === 'published' && !data.publicCopyServed}
              <div class="text-ink-muted text-xs">{$t('protocols.publicCopyNotServed')}</div>
            {/if}
          </div>
          <Pill tone={view.tone} icon={view.icon}>{view.label}</Pill>
        </a>
      {/each}
    </div>
  {/if}
</div>
