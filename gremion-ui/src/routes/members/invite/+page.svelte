<script lang="ts">
  import type { PageData } from './$types'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import InviteForm from '$lib/components/members/InviteForm.svelte'
  import { lang, t } from '$lib/i18n'

  let { data }: { data: PageData } = $props()
</script>

<PageTitle title={$t('members.admin.invite.title')} />

<div lang={$lang}>
  <div class="page-head">
    <div>
      <div class="eyebrow">{$t('nav.section.administration')}</div>
      <h1 class="page-title">{$t('members.admin.invite.title')}</h1>
      <div class="page-sub">{$t('members.admin.invite.intro')}</div>
    </div>
  </div>

  <p class="mb-3 flex flex-wrap gap-x-4 text-sm">
    <a class="inline-flex min-h-[var(--touch-target-min)] items-center underline" href="/members/pending">{$t('members.admin.invite.openInvitations')}</a>
    <a class="inline-flex min-h-[var(--touch-target-min)] items-center underline" href="/members">{$t('members.admin.invite.back')}</a>
  </p>

  <InviteForm units={data.units} customerWide={data.customerWide} customerRoles={data.customerRoles} customerRolesFailed={data.customerRolesFailed} lifespanSeconds={data.lifespanSeconds} />
</div>
