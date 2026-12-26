// The filter with script on: the page stays mounted while the list is loaded anew, so the
// choice has to follow what was loaded.
import { describe, it, expect, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import Page from './+page.svelte';

const committee = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Finanzausschuss',
  description: null,
  parent_id: null,
  created_at: new Date(0),
};
const loaded = (selectedCommitteeId: string | null) =>
  ({ institutionName: 'Gremium', protocols: [], committees: [committee], selectedCommitteeId }) as never;

let close = () => {};
afterEach(() => close());

/** The mounted page, its committee choice and a way to hand it the next loaded data. */
function open(selectedCommitteeId: string | null) {
  const props = $state({ data: loaded(selectedCommitteeId) });
  const target = document.body.appendChild(document.createElement('div'));
  const page = mount(Page, { target, props });
  close = () => {
    void unmount(page);
    target.remove();
  };
  flushSync();
  // Looked up each time: the page may put a new one in place of the old.
  const select = () => target.querySelector('select')!;
  return {
    select,
    // By its text: `value` is '' both for the first choice and for no choice at all.
    shown: () => select().selectedOptions[0]?.textContent?.trim(),
    load(next: string | null) {
      props.data = loaded(next);
      flushSync();
    },
  };
}

describe('/protokolle filter, mounted', () => {
  it('shows "Alle Ausschüsse" again after the filter is reset', () => {
    const { select, shown, load } = open(null);
    select().value = committee.id; // the visitor chooses, then sends the form
    load(committee.id);
    expect(shown()).toBe(committee.name);
    load(null); // "Filter zurücksetzen"
    expect(shown()).toBe('Alle Ausschüsse');
  });

  it('shows "Alle Ausschüsse" for a committee that is not one of the choices', () => {
    const { shown } = open('00000000-0000-4000-8000-000000000009');
    expect(shown()).toBe('Alle Ausschüsse');
  });

  it('drops a choice that was not sent when such a filter is reset', () => {
    const { select, shown, load } = open('00000000-0000-4000-8000-000000000009');
    select().value = committee.id; // chosen, but the form is not sent
    load(null); // "Filter zurücksetzen"
    expect(shown()).toBe('Alle Ausschüsse');
  });
});
