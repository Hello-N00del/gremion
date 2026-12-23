<script lang="ts">
  import type { PageData } from './$types'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import PendingList from '$lib/components/members/PendingList.svelte'
  import { lang, t } from '$lib/i18n'

  let { data }: { data: PageData } = $props()
</script>

<PageTitle title={$t('members.admin.invite.pending.title')} />

<div lang={$lang}>
  <div class="page-head">
    <div>
      <div class="eyebrow">{$t('nav.section.administration')}</div>
      <h1 class="page-title">{$t('members.admin.invite.pending.title')}</h1>
      <div class="page-sub">{$t('members.admin.invite.pending.intro')}</div>
    </div>
  </div>

  <p class="mb-3 flex flex-wrap gap-x-4 text-sm">
    <a class="inline-flex min-h-[var(--touch-target-min)] items-center underline" href="/members/invite">{$t('members.admin.invite.newInvite')}</a>
    <a class="inline-flex min-h-[var(--touch-target-min)] items-center underline" href="/members">{$t('members.admin.invite.back')}</a>
  </p>

  <PendingList
    invites={data.invites}
    directoryUnavailable={data.directoryUnavailable}
    truncated={data.truncated}
    error={data.error}
    maxResends={data.maxResends}
    lifespanSeconds={data.lifespanSeconds}
  />
</div>
