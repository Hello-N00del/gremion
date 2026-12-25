// gremion-public/src/lib/server/public-db.visibility.test.ts
// #250 — assert the public DB layer never projects committee_only org units or
// their protocols across the anonymous boundary. We capture the static SQL the
// query functions build (the postgres tagged-template chunks) and assert the
// visibility filter is present.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$env/dynamic/private', () => ({
  env: { GREMION_PUBLIC_DB_URL: 'postgres://mock:mock@localhost/mock' },
}));

// Record the static SQL text of each tagged-template call. The first argument
// to a tagged template is the array of literal chunks; interpolated values land
// between them, so joining the chunks reconstructs the static query skeleton
// (which is where our literal `visibility = 'all_members'` filter lives).
const sqlCalls: string[] = [];
vi.mock('postgres', () => {
  const sql = Object.assign(
    (strings: TemplateStringsArray, ..._values: unknown[]) => {
      if (Array.isArray(strings)) sqlCalls.push(strings.join(' ? '));
      return Promise.resolve([]);
    },
    { unsafe: () => Promise.resolve([]), end: () => Promise.resolve() }
  );
  return { default: () => sql };
});

import {
  getAllCommittees,
  getPublishedProtocols,
  getPublishedProtocolById,
} from './public-db.js';

const lastSql = () => sqlCalls[sqlCalls.length - 1];

describe('#250 — committee visibility never crosses the public boundary', () => {
  beforeEach(() => {
    sqlCalls.length = 0;
  });

  it('getAllCommittees filters to all_members and does not project the visibility column', async () => {
    await getAllCommittees();
    const sql = lastSql();
    expect(sql).toMatch(/visibility\s*=\s*'all_members'/);
    // The visibility tier must not appear in the SELECT projection.
    const projection = sql.slice(0, sql.search(/\bFROM\b/i));
    expect(projection).not.toMatch(/visibility/i);
  });

  it('getPublishedProtocols restricts to all_members committees', async () => {
    await getPublishedProtocols();
    expect(lastSql()).toMatch(/c\.visibility\s*=\s*'all_members'/);
  });

  it('getPublishedProtocols keeps the optional committee filter alongside the visibility gate', async () => {
    await getPublishedProtocols('00000000-0000-0000-0000-000000000000');
    const sql = lastSql();
    expect(sql).toMatch(/c\.visibility\s*=\s*'all_members'/);
    expect(sql).toMatch(/p\.committee_id\s*=/);
  });

  it('getPublishedProtocolById restricts to all_members committees', async () => {
    await getPublishedProtocolById('00000000-0000-0000-0000-000000000000');
    expect(lastSql()).toMatch(/c\.visibility\s*=\s*'all_members'/);
  });
});

// The lists show title, body, date and the PDF link, so their query selects no more than that.
describe('what the queries for protocols select', () => {
  beforeEach(() => {
    sqlCalls.length = 0;
  });

  const selected = (sql: string) => sql.slice(0, sql.search(/\bFROM\b/i));

  it('the list query selects neither the text of the minutes nor the path of the file', async () => {
    await getPublishedProtocols();
    // The PDF link only asks whether there is a file, inside its CASE.
    const columns = selected(lastSql()).replace(/\bCASE\b[\s\S]*?\bEND\b/gi, '');
    expect(columns).toMatch(/p\.title/);
    expect(columns).not.toMatch(/body_html|pdf_nextcloud_path|p\.\*/);
    expect(selected(lastSql())).toMatch(/AS pdf_url/);
  });

  it('the query for one protocol selects its text', async () => {
    await getPublishedProtocolById('00000000-0000-0000-0000-000000000000');
    expect(selected(lastSql())).toMatch(/p\.body_html/);
  });
});
