// The filter of the list of minutes is a plain GET form: sending it needs no script.
import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import { readFileSync } from 'node:fs';
import Page from './+page.svelte';

const committee = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Finanzausschuss',
  description: null,
  parent_id: null,
  created_at: new Date(0),
};
const data = { institutionName: 'Gremium', protocols: [], committees: [committee], selectedCommitteeId: null };

const form = (selectedCommitteeId: string | null = null) => {
  const { body } = render(Page, { props: { data: { ...data, selectedCommitteeId } as never } });
  return body.match(/<form[\s\S]*?<\/form>/)?.[0] ?? '';
};

describe('/protokolle filter', () => {
  it('is a GET form with the committee choice and a submit button', () => {
    expect(form()).toMatch(/<form[^>]*method="get"/);
    expect(form()).toMatch(/<select[^>]*name="ausschuss"/);
    expect(form()).toMatch(/<button[^>]*type="submit"[^>]*>\s*Filtern\s*<\/button>/);
  });

  // Without script the page as sent is all there is, so it has to mark the choice itself.
  it('marks the committee the list is filtered by as the chosen one', () => {
    const chosen = [...form(committee.id).matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)]
      .filter((m) => /\sselected\b/.test(m[1]!))
      .map((m) => m[2]!.replace(/<!--[\s\S]*?-->/g, '').trim());
    expect(chosen).toEqual([committee.name]);
  });

  // WCAG 2.2, 3.2.2 On Input: the list changes when the button is used, not while choosing.
  it('does not send the form when the choice changes', () => {
    const source = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8');
    expect(source).not.toMatch(/onchange|\.submit\(\)/);
  });
});
