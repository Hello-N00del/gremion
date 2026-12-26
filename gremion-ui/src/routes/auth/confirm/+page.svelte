<script lang="ts">
  import { t } from '$lib/i18n'
  import { signIn } from '@auth/sveltekit/client'
  import { onMount } from 'svelte'
  import PageTitle from '$lib/components/PageTitle.svelte'

  let { data } = $props()

  onMount(() => {
    // The 3rd argument goes to the Keycloak authorize URL: prompt=login and max_age=0 ask for the password although the person is signed in,
    // and make Keycloak state the time of that sign-in (auth_time). No acr_values: this is not the second-factor step-up.
    signIn('keycloak', { callbackUrl: data.returnTo }, { prompt: 'login', max_age: '0' })
  })
</script>

<PageTitle title={$t('auth.confirmWithPassword')} />

<main class="flex min-h-screen items-center justify-center bg-paper p-4">
  <div class="w-full max-w-sm text-center" role="status" aria-live="polite">
    <h1 class="text-base font-semibold text-ink">{$t('auth.confirmWithPassword')}</h1>
    <p class="mt-2 text-sm text-ink-muted">{$t('auth.confirmWithPasswordWhy')}</p>
  </div>
</main>
