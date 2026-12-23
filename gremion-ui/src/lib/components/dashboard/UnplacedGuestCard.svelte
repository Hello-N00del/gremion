<script lang="ts">
  import { t } from '$lib/i18n'
  import Icon from '$lib/components/ui/Icon.svelte'

  // Unplaced guest (Task 3.3, screen 27): invited, not yet assigned to a
  // Gremium. The parent gates rendering on `unplaced`; this component only
  // owns the empty-state markup + styling.
  // `councilAdmins`: whom to ask, by name. Null (the roster is not in the kernel)
  // leaves the card without that line; `unread` says the names could not be read.
  let {
    gremiumSingular,
    councilAdmin,
    councilAdmins = null,
  }: { gremiumSingular: string; councilAdmin: string; councilAdmins?: string[] | 'unread' | null } = $props()
</script>

<div class="card empty-state unplaced-card">
  <div class="glyph"><Icon name="users" size={22} /></div>
  <div class="ttl">{$t('dashboard.invitedNotYetAssigned')}</div>
  <div class="sub">
    {$t('dashboard.accessActiveButNot', { gremiumSingular, councilAdmin, gremiumSingular2: gremiumSingular })}
  </div>
  {#if councilAdmins === 'unread'}
    <div class="sub unplaced-contacts" data-testid="unplaced-contacts">
      {$t('dashboard.unplacedNamesUnread', { councilAdmin })}
    </div>
  {:else if councilAdmins !== null}
    <div class="sub unplaced-contacts" data-testid="unplaced-contacts">
      {councilAdmins.length > 0
        ? $t('invite.unplaced.contacts', { names: councilAdmins.join(', ') })
        : $t('invite.unplaced.noContact', { councilAdmin })}
    </div>
  {/if}
  <div class="unplaced-actions">
    <a class="btn btn-sm" href="/settings"><Icon name="settings" size={14} /> {$t('dashboard.profileAccount')}</a>
  </div>
</div>

<style>
  /* .card + .empty-state come from app.css; the local .card override below
     (overflow: hidden) still applies here — this block adds only the action
     row + spacing plus the button styling the action link needs. */
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    box-shadow: var(--sh-1);
    overflow: hidden;
  }
  .unplaced-card {
    margin-top: 8px;
  }
  .unplaced-contacts {
    margin-top: 8px;
    overflow-wrap: anywhere;
  }
  .unplaced-actions {
    display: flex;
    gap: 8px;
    justify-content: center;
    flex-wrap: wrap;
    margin-top: 18px;
  }

  /* Buttons */
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 14px;
    border-radius: var(--r-sm);
    background: var(--surface);
    border: 1px solid var(--border-strong);
    color: var(--ink);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    text-decoration: none;
    transition: all var(--d-fast);
    line-height: 1;
  }
  .btn:hover {
    background: var(--surface-2);
  }
  .btn-sm {
    padding: 5px 10px;
    font-size: 12px;
  }
</style>
