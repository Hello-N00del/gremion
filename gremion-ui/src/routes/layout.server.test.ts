import { describe, test, it, expect, vi, beforeEach, afterEach } from 'vitest';

// `vi.hoisted` + `vi.mock` is the repo's mocking idiom (see settings.test.ts /
// is-enabled.test.ts): the factory references hoisted `vi.fn()`s rather than
// plain `const`s, which `vi.mock` hoisting would otherwise read before init.
//
// We mock `$lib/server/config` so a test can flip `modules.finance` ON/OFF, and
// `$lib/server/db` so we can hand `loadCounts` a recording `sql` spy and assert
// WHICH queries it issues. `beforeEach` installs finance-ON + a fresh spy so the
// pre-existing role-aware-nav tests below keep passing unchanged.
const { mockReadConfig, mockGetDb } = vi.hoisted(() => ({
  mockReadConfig: vi.fn(),
  mockGetDb: vi.fn(),
}));
vi.mock('$lib/server/config', () => ({ readConfig: mockReadConfig }));
vi.mock('$lib/server/db', () => ({ getDb: mockGetDb }));

// Level 1 (the platform enablement, TASK-044-b) is enforced only where PLATFORM_ENABLEMENT_DATABASE_URL is set:
// a test switches it on through this overlay, every other key reads through to the real environment module.
const { enablementEnv } = vi.hoisted(() => ({ enablementEnv: {} as Record<string, string | undefined> }));
vi.mock('$env/dynamic/private', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$env/dynamic/private')>();
  return { ...actual, env: new Proxy(actual.env, { get: (t, k) => (k in enablementEnv ? enablementEnv[k as string] : (t as Record<string | symbol, unknown>)[k]) }) };
});
vi.mock('$lib/server/tenant/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/tenant/context')>()),
  getTenant: () => ({ id: 'tenant-1' }),
}));

import { load } from './+layout.server';
import { Role } from '$lib/auth';
import type { NavItem } from '$lib/components/layout/nav-schema';
import {
  registerDataProvider,
  _resetRuntimeRegistryForTests,
} from '$lib/server/modules/runtime-registry';

// A minimal config the shell's loadBrand()/financeEnabled reads tolerate. Only
// `modules` and `brand`/`org` are touched by the shell load; everything else can
// be omitted (loadBrand try-catches and resolveBrand back-fills defaults).
const configWithFinance = (finance: boolean) => ({
  modules: { files: true, messages: true, calendar: true, users: true, finance, elections: true },
  brand: {
    product: 'Musterrat',
    logo_letter: 'S',
    org_short: 'Muster-HS',
    term: 'SoSe 26',
    version: 'v2.4',
  },
  org: { name: 'Muster-HS', domain: 'stura.example.org' },
});

// A tagged-template `sql` spy that records every query it receives (the static
// template-string parts joined by '?', so the recorded string contains the
// literal SQL but not interpolated values). Returns a benign single COUNT row so
// loadCounts resolves to numeric badges without a real Postgres.
function makeRecordingSql() {
  const queries: string[] = [];
  const sql = (strings: TemplateStringsArray, ..._values: unknown[]) => {
    queries.push(strings.join('?'));
    return Promise.resolve([{ n: 0 }]);
  };
  return { sql, queries };
}

beforeEach(() => {
  // Default posture for the pre-existing nav/counts tests: finance ON, a working
  // (recording) db spy. These tests never inspect `queries`, so the spy is inert
  // for them; the genuine-gate test below overrides readConfig to finance OFF.
  mockReadConfig.mockReturnValue(configWithFinance(true));
  mockGetDb.mockReturnValue(makeRecordingSql().sql);

  // Session-A inversion A3a: the finance pending-approvals COUNT no
  // longer lives in the layout — finance/register.server.ts registers it as a
  // request-time data provider on the runtime-registry, and loadCounts invokes
  // the registered provider (only when canApprove && financeEnabled). In a unit
  // test no register.server.ts barrel runs, so we register the SAME provider the
  // finance module ships, backed by the mocked getDb() so the recording sql spy
  // still observes the `finance.approval` COUNT. Reset first so each test starts
  // from a clean registry, then register the production query.
  _resetRuntimeRegistryForTests();
  registerDataProvider('finance:pending-approvals-count', async () => {
    const sql = mockGetDb() as (s: TemplateStringsArray, ...v: unknown[]) => Promise<{ n: number }[]>;
    const [row] = await sql`SELECT COUNT(*)::int AS n FROM finance.approval WHERE status = 'pending'`;
    return row?.n ?? 0;
  });
});

// `load` is typed as LayoutServerLoad, whose return union includes `void`
// (SvelteKit allows load() to return nothing). Narrow to the runtime shape.
type LoadResult = {
  session: { user: unknown } | null;
  nav: NavItem[];
  counts: { approvals: number; liveVotes: number; unread: number };
};

// Track the invalidation keys `load` registers via event.depends(). The shell
// load declares 'app:unread' so the messages page can refresh the unread badge
// via invalidate('app:unread') without a full navigation.
let dependedKeys: string[] = [];

const eventStub = (roles: Role[] | null, groups: string[] = []) =>
  ({
    // A real LayoutServerLoadEvent always carries `url`. The disabled-module page gate no longer lives in this
    // load (hooks.server.ts answers those requests before any route resolves), so the stub only mirrors the shape.
    url: new URL('http://localhost/'),
    depends: (...keys: string[]) => {
      dependedKeys.push(...keys);
    },
    locals: {
      // P2.2-auth A4: the nav filter consults capabilitiesForTenant(locals.tenant);
      // a config WITHOUT a roles override resolves to the golden CAPABILITIES, so
      // every pre-existing assertion below is byte-identical.
      tenant: { config: {} },
      auth: async () =>
        roles === null
          ? null
          : {
              user: { id: 'u', name: 'Test', email: 't@example.com', roles, groups },
              expires: '2099-01-01T00:00:00.000Z',
            },
    },
  }) as unknown as Parameters<typeof load>[0];

const topLabels = (nav: NavItem[]) => nav.map((i) => i.label);

describe('+layout.server load — role-aware nav filtering', () => {
  test('member session sees the member sections (no Finanzen — carved) but not Öffentlichkeit', async () => {
    // Governance-only kernel: the Finanzen section rode out with the finance
    // module. A member sees Arbeitsbereich + Gremien + Verwaltung; Öffentlichkeit
    // stays council-admin-only, so it remains hidden for a member.
    const result = (await load(eventStub([Role.Member], ['mitglied']))) as LoadResult;
    expect(topLabels(result.nav)).toEqual([
      'Arbeitsbereich',
      'Gremien',
      'Verwaltung',
    ]);
    expect(result.session?.user).toBeTruthy();
  });

  test('it-admin session sees all four kernel sections', async () => {
    const result = (await load(eventStub([Role.ITAdmin], ['admin']))) as LoadResult;
    expect(topLabels(result.nav)).toEqual([
      'Arbeitsbereich',
      'Gremien',
      'Öffentlichkeit',
      'Verwaltung',
    ]);
  });

  test('unauthenticated request returns null session with the guest-visible workspace and Gremien sections', async () => {
    // v6: committees + protokolle are guest-readable, so the Gremien section now
    // surfaces its guest items for an unauthenticated visitor too (the load floors
    // the role set at Guest). Finanzen/Öffentlichkeit/Verwaltung stay hidden.
    const result = (await load(eventStub(null))) as LoadResult;
    expect(result.session).toBeNull();
    expect(topLabels(result.nav)).toEqual(['Arbeitsbereich', 'Gremien']);
  });

  test('returns a numeric counts shape for the sidebar badges', async () => {
    const result = (await load(eventStub([Role.ITAdmin], ['admin']))) as LoadResult;
    expect(result.counts).toEqual({
      approvals: expect.any(Number),
      liveVotes: expect.any(Number),
      unread: expect.any(Number),
    });
  });

  test('exposes a Matrix unread field that defaults to 0 without an access token', async () => {
    // The eventStub provides no locals.accessToken, so loadUnread short-circuits
    // to 0 (it never reaches a live Synapse) — the badge stays hidden.
    const result = (await load(eventStub([Role.Member], ['mitglied']))) as LoadResult;
    expect(result.counts.unread).toBe(0);
  });

  test('registers the app:unread invalidation key so the unread badge can refresh in place', async () => {
    dependedKeys = [];
    await load(eventStub([Role.Member], ['mitglied']));
    expect(dependedKeys).toContain('app:unread');
  });

  test('reads event.url.pathname so SvelteKit re-runs the root load on every client-side navigation (url dependency)', async () => {
    // SvelteKit only re-runs a server load on navigation when it touched `event.url` (uses.url). The disabled-module
    // gate that used to read url.pathname here moved to hooks.server.ts; without a deliberate read the root load
    // stops refreshing nav, counts, instanceState and session on navigation, and a client-side nav to a module page
    // without its own server load never sends __data.json, so it never reaches the hook gate (no notice).
    const accessed: string[] = [];
    const base = new URL('http://localhost/');
    const trackedUrl = new Proxy(base, {
      get(target, prop) {
        accessed.push(String(prop));
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const ev = eventStub([Role.Member], ['mitglied']) as unknown as { url: URL };
    ev.url = trackedUrl;
    await load(ev as unknown as Parameters<typeof load>[0]);
    expect(accessed).toContain('pathname');
  });
});

describe('+layout.server load — governance-only kernel counts (finance carved out)', () => {
  // Carve note: the finance approvals COUNT lived behind a finance data provider
  // gated by `canApprove && financeEnabled`. In the governance-only kernel the
  // finance CAPABILITIES are absent (so canApproveAny() is always false) AND no
  // tenant config carries `modules.finance === true` — either gate alone
  // suppresses the query, so the finance provider is NEVER invoked. The always-on
  // liveVotes COUNT (committee_elections — the migration-004 governance bridge)
  // stays kernel-owned and IS always issued. We hand loadCounts a recording `sql`
  // spy and assert on the queries it actually received.
  //
  // The session group used to be an "approver" (ref-finanzen-hv), but with the
  // finance capability gone that grants nothing — which is the point: the finance
  // query is genuinely unreachable in the kernel.
  const FORMER_APPROVER_GROUP = 'ref-finanzen-hv'; // no longer grants anything (kernel CAPABILITIES is empty)

  it('NEVER issues the finance.approval query in the kernel (finance carved out), even for a former approver group', async () => {
    mockReadConfig.mockReturnValue(configWithFinance(false));
    const { sql, queries } = makeRecordingSql();
    mockGetDb.mockReturnValue(sql);

    await load(eventStub([Role.Member], [FORMER_APPROVER_GROUP]));

    // load DID run loadCounts (the always-on committee_elections votes count was
    // issued — the governance bridge) ...
    expect(queries.some((q) => q.includes('committee_elections'))).toBe(true);
    // ... and the finance COUNT was never issued (no finance capability + finance OFF).
    expect(queries.some((q) => q.includes('finance.approval'))).toBe(false);

    // End-to-end nav seam: the layout `load` returns the *filtered* nav, and the
    // Finanzen rail entry is absent in the kernel (the finance module's nav
    // fragment is gone). Flatten every section + child label and assert 'Finanzen'
    // appears nowhere.
    const result = (await load(eventStub([Role.Member], [FORMER_APPROVER_GROUP]))) as LoadResult;
    const allLabels = result.nav.flatMap((entry) =>
      entry.kind === 'section'
        ? [entry.label, ...entry.children.map((c) => c.label)]
        : [entry.label]
    );
    expect(allLabels).not.toContain('Finanzen');
  });

  it('still issues the always-on committee_elections liveVotes COUNT (governance bridge) even with finance config ON', async () => {
    // Even if a stale config still names finance ON, the kernel has no finance
    // capability so canApprove is false → the finance provider is not invoked,
    // while the governance liveVotes COUNT is always issued.
    mockReadConfig.mockReturnValue(configWithFinance(true));
    const { sql, queries } = makeRecordingSql();
    mockGetDb.mockReturnValue(sql);

    await load(eventStub([Role.Member], [FORMER_APPROVER_GROUP]));

    expect(queries.some((q) => q.includes('committee_elections'))).toBe(true);
    expect(queries.some((q) => q.includes('finance.approval'))).toBe(false);
  });
});

describe('+layout.server load — running polls count as live votes', () => {
  // The "N Abstimmungen laufen" sentence, the KPI tile, the card and the sidebar badge all read
  // counts.liveVotes. It used to be the tracked committee elections alone, so a running poll never counted.
  const withElections = (n: number) => {
    mockGetDb.mockReturnValue(() => Promise.resolve([{ n }]));
  };
  const configWithVotes = (votes: boolean | undefined) => ({
    ...configWithFinance(false),
    modules: { ...configWithFinance(false).modules, ...(votes === undefined ? {} : { votes }) },
  });
  const liveVotes = async () => ((await load(eventStub([Role.Member], ['mitglied']))) as LoadResult).counts.liveVotes;

  it('adds the running polls to the tracked elections', async () => {
    withElections(2);
    registerDataProvider('votes:running-polls-count', async () => 3);
    expect(await liveVotes()).toBe(5);
  });

  it('counts a running poll when there are no elections at all (the reported 0)', async () => {
    withElections(0);
    registerDataProvider('votes:running-polls-count', async () => 1);
    expect(await liveVotes()).toBe(1);
  });

  it('with no votes module registered the elections count stands alone', async () => {
    withElections(2);
    expect(await liveVotes()).toBe(2);
  });

  it('does not ask for polls while the votes module is switched off for the tenant', async () => {
    withElections(2);
    mockReadConfig.mockReturnValue(configWithVotes(false));
    const provider = vi.fn(async () => 3);
    registerDataProvider('votes:running-polls-count', provider);
    expect(await liveVotes()).toBe(2);
    expect(provider).not.toHaveBeenCalled();
  });

  it('asks while the votes key is absent (absent = on)', async () => {
    withElections(0);
    mockReadConfig.mockReturnValue(configWithVotes(undefined));
    registerDataProvider('votes:running-polls-count', async () => 4);
    expect(await liveVotes()).toBe(4);
  });

  it('a provider that fails leaves the elections count and the rest of the shell intact', async () => {
    withElections(2);
    registerDataProvider('votes:running-polls-count', async () => {
      throw new Error('polls unreachable');
    });
    expect(await liveVotes()).toBe(2);
  });
});

describe('+layout.server load — the unread count follows the messages module switch', () => {
  // The unread provider asks the chat service; a tenant with the messages module off must not reach it.
  const configWithMessages = (messages: boolean | undefined) => ({
    ...configWithFinance(false),
    modules: { ...configWithFinance(false).modules, ...(messages === undefined ? {} : { messages }) },
  });
  const unread = async () => {
    const event = eventStub([Role.Member], ['mitglied']);
    (event.locals as unknown as { accessToken: string }).accessToken = 'token-1';
    return ((await load(event)) as LoadResult).counts.unread;
  };

  it('does not ask the provider while the messages module is switched off for the tenant', async () => {
    mockReadConfig.mockReturnValue(configWithMessages(false));
    const provider = vi.fn(async (_token: string | null) => 7);
    registerDataProvider('messages:unread-count', provider);
    expect(await unread()).toBe(0);
    expect(provider).not.toHaveBeenCalled();
  });

  it('asks the provider with the access token while the module is on', async () => {
    mockReadConfig.mockReturnValue(configWithMessages(true));
    const provider = vi.fn(async (_token: string | null) => 7);
    registerDataProvider('messages:unread-count', provider);
    expect(await unread()).toBe(7);
    expect(provider).toHaveBeenCalledWith('token-1');
  });

  it('does not ask the provider when the module configuration cannot be read', async () => {
    mockReadConfig.mockImplementation(() => {
      throw new Error('config unavailable')
    })
    const provider = vi.fn(async (_token: string | null) => 7)
    registerDataProvider('messages:unread-count', provider)
    expect(await unread()).toBe(0)
    expect(provider).not.toHaveBeenCalled()
  })

  it('asks while the messages key is absent (absent = on)', async () => {
    mockReadConfig.mockReturnValue(configWithMessages(undefined));
    registerDataProvider('messages:unread-count', async () => 2);
    expect(await unread()).toBe(2);
  });
});

describe('+layout.server load — level 1 (the platform enablement) narrows what the shell offers', () => {
  const allOn = () => ({
    ...configWithFinance(false),
    modules: { files: true, messages: true, calendar: true, votes: true, elections: true, board: true },
  });
  const flatLabels = (nav: NavItem[]): string[] =>
    nav.flatMap((i) => [i.label, ...(((i as { children?: NavItem[] }).children ?? []).map((c) => c.label))]);
  const run = async () => {
    const event = eventStub([Role.ITAdmin], ['admin']);
    (event.locals as unknown as { accessToken: string }).accessToken = 'token-1';
    return (await load(event)) as LoadResult;
  };
  async function enforce(read: () => Promise<ReadonlySet<string>>) {
    enablementEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform';
    const { _setLevel1ReaderForTests } = await import('$lib/server/module-level1');
    const spy = vi.fn(read);
    _setLevel1ReaderForTests(spy);
    return spy;
  }
  afterEach(async () => {
    delete enablementEnv.PLATFORM_ENABLEMENT_DATABASE_URL;
    (await import('$lib/server/module-level1'))._setLevel1ReaderForTests(null);
  });

  it('level 1 off for messaging + votes (level 2 on): neither provider is asked and the nav drops the messages entry', async () => {
    mockReadConfig.mockReturnValue(allOn());
    const unreadProvider = vi.fn(async (_t: string | null) => 7);
    const pollsProvider = vi.fn(async () => 3);
    registerDataProvider('messages:unread-count', unreadProvider);
    registerDataProvider('votes:running-polls-count', pollsProvider);
    mockGetDb.mockReturnValue(() => Promise.resolve([{ n: 0 }]));
    const baseline = flatLabels((await run()).nav);
    expect(baseline).toContain('Chat');

    await enforce(async () => new Set(['calendar', 'files']));
    unreadProvider.mockClear();
    pollsProvider.mockClear();
    const result = await run();
    expect(result.counts.unread).toBe(0);
    expect(unreadProvider).not.toHaveBeenCalled();
    expect(pollsProvider).not.toHaveBeenCalled();
    expect(flatLabels(result.nav)).not.toContain('Chat');
  });

  it('level 1 on for messaging: the provider is asked with the token, one platform read for the load', async () => {
    mockReadConfig.mockReturnValue(allOn());
    registerDataProvider('messages:unread-count', async () => 7);
    const spy = await enforce(async () => new Set(['messaging', 'votes', 'calendar', 'files', 'board']));
    const result = await run();
    expect(result.counts.unread).toBe(7);
    expect(flatLabels(result.nav)).toContain('Chat');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('level 1 unreadable: every toggleable module reads as off (nothing is asked, the shell still renders)', async () => {
    mockReadConfig.mockReturnValue(allOn());
    const provider = vi.fn(async (_t: string | null) => 7);
    registerDataProvider('messages:unread-count', provider);
    await enforce(async () => {
      throw new Error('down');
    });
    const result = await run();
    expect(result.counts.unread).toBe(0);
    expect(provider).not.toHaveBeenCalled();
    expect(flatLabels(result.nav)).not.toContain('Chat');
    expect(result.session).not.toBeNull();
  });

  it('without the platform URL nothing is read and the shell is as before', async () => {
    mockReadConfig.mockReturnValue(allOn());
    const spy = vi.fn(async () => new Set<string>());
    (await import('$lib/server/module-level1'))._setLevel1ReaderForTests(spy);
    registerDataProvider('messages:unread-count', async () => 7);
    expect((await run()).counts.unread).toBe(7);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('+layout.server load — the pages the top bar path may lead to', () => {
  const COMMITTEE = '0b0f6c1e-6d0a-4f0e-9a43-0f7f6f1f2a10';

  async function crumbPages(roles: Role[] | null, routeId: string, pathname: string): Promise<string[]> {
    const event = eventStub(roles, ['mitglied']) as unknown as { url: URL; route: { id: string } };
    event.url = new URL(`http://localhost${pathname}`);
    event.route = { id: routeId };
    return ((await load(event as unknown as Parameters<typeof load>[0])) as unknown as { crumbPages: string[] }).crumbPages;
  }

  it('names the members page above a committee page', async () => {
    expect(await crumbPages([Role.Member], '/members/committees/[id]', `/members/committees/${COMMITTEE}`)).toEqual([
      '/members',
    ]);
  });

  it('names nothing this person may not open, and nothing for a request without a session', async () => {
    mockReadConfig.mockReturnValue({ ...configWithFinance(false), modules: { newsletter: true } });
    expect(await crumbPages([Role.Member], '/newsletter/lists', '/newsletter/lists')).toEqual([]);
    expect(await crumbPages([Role.Finance], '/newsletter/lists', '/newsletter/lists')).toEqual(['/newsletter']);
    expect(await crumbPages(null, '/newsletter/lists', '/newsletter/lists')).toEqual([]);
  });

  it('names no page of a module that is switched off', async () => {
    const lists = () => crumbPages([Role.Member], '/content/lists', '/content/lists');
    mockReadConfig.mockReturnValue({ ...configWithFinance(false), modules: { content: true } });
    expect(await lists()).toEqual(['/content']);
    mockReadConfig.mockReturnValue({ ...configWithFinance(false), modules: { content: false } });
    expect(await lists()).toEqual([]);
  });

  it('names nothing while the module configuration cannot be read, and still renders the shell', async () => {
    mockReadConfig.mockImplementation(() => {
      throw new Error('unreadable');
    });
    expect(await crumbPages([Role.Member], '/content/lists', '/content/lists')).toEqual([]);
  });
});
