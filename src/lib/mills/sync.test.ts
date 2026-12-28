import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CiBranch,
  CiJobsPage,
  Forge,
  IssuesByNumberPage,
  IssuesPage,
  PullStatusPage,
} from "../pacts/forge";
import type { CiJob, FetchedIssue, PullStatus, Relations } from "../pacts/issues";

import { cachedIssue, DASHBOARD, makeIssue, makeJob, REPO } from "../__fixtures__/issues";
import { Db } from "../links/db/sqlite";
import { ConfigSchema } from "../pacts/config";
import { InvalidError, SyncBusyError } from "../pacts/services";
import { IDLE_PAUSE_MS } from "../specs";
import { closedPlan, closedSince, nextDue, staleRepos, type SyncDeps, Syncer } from "./sync";

interface ForgeData {
  /** Pages of issues, of PRs and of CI branches. */
  issues?: FetchedIssue[][];
  pulls?: FetchedIssue[][];
  /** The issues a query by number finds. */
  known?: FetchedIssue[];
  /** Pages of the open issues' relations. */
  relations?: Relations[][];
  branches?: CiBranch[][];
  remaining?: number;
  /** PRs whose status is conflicting. */
  conflicting?: number[];
  /** The jobs a job query returns for the branches it is asked for. */
  jobs?: CiJob[];
  /** Branches a job query fails on. */
  failed?: string[];
  /** Repos every issue query fails on, read per query. */
  broken?: Set<string>;
}

/** A forge serving `data`, every method a spy recording what the sync asked for. */
function fakeForge({
  issues = [],
  pulls = [],
  known = [],
  relations = [],
  remaining = 5000,
  conflicting = [],
  branches = [],
  jobs = [],
  failed = [],
  broken = new Set(),
}: ForgeData = {}) {
  /** `pages` as the forge serves them: one page at least, each made of its items by `wrap`. */
  async function* paged<T, P>(pages: T[][], wrap: (items: T[]) => P) {
    const served = pages.length > 0 ? pages : [[]];
    for (const [index, items] of served.entries()) {
      yield { ...wrap(items), hasNextPage: index + 1 < served.length, rateRemaining: remaining };
    }
  }
  const issuesPages = (pages: FetchedIssue[][]): AsyncGenerator<IssuesPage> =>
    paged(pages, (items) => ({ issues: items }));
  return {
    issues: vi.fn<Forge["issues"]>(async function* (repo) {
      if (broken.has(repo)) throw new Error("boom");
      yield* issuesPages(issues);
    }),
    pulls: vi.fn<Forge["pulls"]>(() => issuesPages(pulls)),
    issuesByNumber: vi.fn(async function* (
      repo: string,
      numbers: number[],
    ): AsyncGenerator<IssuesByNumberPage> {
      if (numbers.length === 0) return;
      yield {
        issues: known.filter((issue) => issue.repo === repo && numbers.includes(issue.number)),
        hasNextPage: false,
        rateRemaining: remaining,
      };
    }),
    relations: vi.fn<Forge["relations"]>(() => paged(relations, (items) => ({ relations: items }))),
    pullStatuses: vi.fn(async function* (
      _: string,
      numbers: number[],
    ): AsyncGenerator<PullStatusPage> {
      if (numbers.length === 0) return;
      yield {
        statuses: numbers.map((number): PullStatus => ({
          number,
          statuses: conflicting.includes(number) ? ["is:conflicting"] : [],
        })),
        hasNextPage: false,
        rateRemaining: remaining,
      };
    }),
    ciBranches: vi.fn<Forge["ciBranches"]>(() => paged(branches, (items) => ({ branches: items }))),
    ciJobs: vi.fn(async function* (_: string, asked: CiBranch[]): AsyncGenerator<CiJobsPage> {
      const names = new Set(asked.map(({ name }) => name));
      if (names.size === 0) return;
      yield {
        jobs: jobs.filter((job) => names.has(job.branch)),
        failed: failed.filter((name) => names.has(name)),
        hasNextPage: false,
        rateRemaining: remaining,
      };
    }),
    viewer: vi.fn(async () => "me"),
    repoLabels: vi.fn(async () => [{ name: "bug", color: "ff0000", description: null }]),
  } satisfies Forge;
}

const under = (number: number) => ({ parent: { repo: REPO, number, state: "OPEN" as const } });

const closes = (repo: string, number: number) => ({
  kind: "pr" as const,
  linked: [{ repo, number }],
});

const issues = (...numbers: number[]) => numbers.map((number) => makeIssue({ number }));

const ciBranches = (count: number): CiBranch[] =>
  Array.from({ length: count }, (_, i) => ({ name: `b${i + 1}`, suites: false }));

const EMPTY_PAGE: IssuesPage = {
  issues: [],
  hasNextPage: false,
  rateRemaining: 5000,
};

/** `pages` as a forge method returns them, each awaited when the sync asks for it. */
async function* pagesOf<P>(...pages: (P | Promise<P>)[]): AsyncGenerator<P> {
  yield* pages;
}

/** One page, then a failure: a sync that asks for the page after it breaks the test. */
async function* pageThenFail<P>(page: P): AsyncGenerator<P> {
  yield page;
  throw new Error("asked for a page after the last one the sync may read");
}

const now = new Date("2026-05-01T12:00:00Z");

/** A Syncer over `forge` whose clock stands at `now`, configured with `REPO` alone. */
const syncerWith = (db: Db, forge: Forge, deps: Partial<SyncDeps> = {}) =>
  new Syncer({
    db,
    forges: { github: forge, gitlab: forge },
    config: () => ConfigSchema.parse({ repos: [REPO] }),
    now: () => now,
    ...deps,
  });

/** A config of `REPO` whose one dashboard shows the items closed within `days`. */
const closedWindow = (days: number) => () =>
  ConfigSchema.parse({ repos: [REPO], dashboards: [{ ...DASHBOARD, closedDays: days }] });

describe("Syncer", () => {
  let db: Db;

  beforeEach(() => {
    db = new Db(":memory:");
    // The rows the tests seed came from GitHub; a sync drops rows of no recorded backend.
    db.setSyncState(REPO, { backend: "github" });
  });

  afterEach(() => {
    db.close();
  });

  it("does a full open-only sync the first time, paging and closing stale rows", async () => {
    db.upsertIssues([makeIssue({ number: 99 })]);
    const forge = fakeForge({ issues: [issues(1, 2), issues(3)] });
    const syncer = syncerWith(db, forge);

    const result = await syncer.syncRepo(REPO);

    expect(result).toEqual({ repo: REPO, full: true, upserted: 3, closed: 1 });
    expect(forge.issues.mock.calls).toEqual([[REPO, { since: null, states: "open" }]]);
    expect(cachedIssue(db, REPO, 99)?.state).toBe("CLOSED");
    expect(db.listLabels([REPO]).map((l) => l.name)).toEqual(["bug"]);
    expect(db.getSyncState(REPO)).toMatchObject({
      lastSyncAt: "2026-05-01T12:00:00.000Z",
      lastFullSyncAt: "2026-05-01T12:00:00.000Z",
      lastError: null,
    });
    expect(syncer.status()).toMatchObject({
      version: 1,
      lastSyncAt: "2026-05-01T12:00:00.000Z",
      rateRemaining: 5000,
    });
  });

  it("also fetches the items closed within the window on a full sync", async () => {
    const forge = fakeForge({ issues: [issues(1)] });
    const syncer = syncerWith(db, forge, { config: closedWindow(7) });

    await syncer.syncRepo(REPO);

    const closed = { since: "2026-04-24T12:00:00.000Z", states: "closed" };
    expect(forge.issues.mock.calls).toEqual([
      [REPO, { since: null, states: "open" }],
      [REPO, closed],
    ]);
    expect(forge.pulls.mock.calls.map(([, options]) => options.states)).toEqual(["open", "closed"]);
  });

  it("fetches the issues above an open PR's issue that the cache lacks", async () => {
    const closed = { state: "CLOSED" as const };
    const forge = fakeForge({
      issues: [[makeIssue({ number: 1 }), makeIssue({ number: 5, ...under(4) })]],
      pulls: [
        [
          makeIssue({ number: 10, kind: "pr", linked: [{ repo: REPO, number: 3 }] }),
          makeIssue({ number: 11, kind: "pr", linked: [{ repo: REPO, number: 5 }] }),
        ],
      ],
      known: [
        makeIssue({ number: 2, ...closed, ...under(1) }),
        makeIssue({ number: 3, ...closed, ...under(2) }),
        makeIssue({ number: 4, ...closed, ...under(1) }),
      ],
    });
    const syncer = syncerWith(db, forge);

    await syncer.syncRepo(REPO);

    expect(forge.issuesByNumber.mock.calls).toEqual([
      [REPO, [3, 4]],
      [REPO, [2]],
    ]);
    expect([2, 3, 4].map((number) => cachedIssue(db, REPO, number)?.state)).toEqual([
      "CLOSED",
      "CLOSED",
      "CLOSED",
    ]);

    await syncer.syncRepo(REPO);

    expect(forge.issuesByNumber).toHaveBeenCalledTimes(2);
  });

  it("asks once for an issue the forge lacks, and never outside the configured repos", async () => {
    const linked = [
      { repo: REPO, number: 3 },
      { repo: "other/repo", number: 4 },
    ];
    const forge = fakeForge({ pulls: [[makeIssue({ number: 10, kind: "pr", linked })]] });

    await syncerWith(db, forge).syncRepo(REPO);

    expect(forge.issuesByNumber.mock.calls).toEqual([[REPO, [3]]]);
  });

  it("starts from the synced repo's PRs and looks up issues in any configured repo", async () => {
    const other = "other/repo";
    db.upsertIssues([makeIssue({ number: 20, repo: other, ...closes(other, 4) })]);
    const forge = fakeForge({ pulls: [[makeIssue({ number: 10, ...closes(other, 3) })]] });
    const config = () => ConfigSchema.parse({ repos: [REPO, other] });

    await syncerWith(db, forge, { config }).syncRepo(REPO);

    expect(forge.issuesByNumber.mock.calls).toEqual([[other, [3]]]);
  });

  it("fetches nothing above a closed PR", async () => {
    const linked = [{ repo: REPO, number: 3 }];
    const forge = fakeForge({
      pulls: [[makeIssue({ number: 10, kind: "pr", state: "CLOSED", linked })]],
    });

    await syncerWith(db, forge).syncRepo(REPO);

    expect(forge.issuesByNumber).not.toHaveBeenCalled();
  });

  it("fetches the items closed since the previous sync on a daily full sync", async () => {
    db.setSyncState(REPO, {
      lastSyncAt: "2026-04-29T11:00:00.000Z",
      lastFullSyncAt: "2026-04-29T11:00:00.000Z",
      filledClosedDays: 7,
    });
    const forge = fakeForge();

    await syncerWith(db, forge, { config: closedWindow(7) }).syncRepo(REPO);

    expect(forge.issues.mock.calls.map(([, page]) => page)).toEqual([
      { since: null, states: "open" },
      { since: "2026-04-29T10:58:00.000Z", states: "closed" },
    ]);
    expect(forge.pulls.mock.calls[1]?.[1]).toMatchObject({
      since: "2026-04-29T10:58:00.000Z",
      states: "closed",
    });
    expect(db.getSyncState(REPO)?.filledClosedDays).toBe(7);
  });

  it("fetches the whole window on an incremental sync once the window grew", async () => {
    db.setSyncState(REPO, {
      lastSyncAt: "2026-05-01T11:00:00.000Z",
      lastFullSyncAt: "2026-05-01T11:00:00.000Z",
      filledClosedDays: 7,
    });
    const forge = fakeForge();

    const result = await syncerWith(db, forge, { config: closedWindow(30) }).syncRepo(REPO);

    expect(result.full).toBe(false);
    expect(forge.issues.mock.calls.map(([, page]) => page)).toEqual([
      { since: "2026-05-01T10:58:00.000Z", states: "all" },
      { since: "2026-04-01T12:00:00.000Z", states: "closed" },
    ]);
    expect(db.getSyncState(REPO)?.filledClosedDays).toBe(30);
  });

  it("syncs incrementally afterwards with an overlapping since and all states", async () => {
    db.setSyncState(REPO, {
      lastSyncAt: "2026-05-01T11:00:00.000Z",
      lastFullSyncAt: "2026-05-01T11:00:00.000Z",
    });
    db.upsertIssues([makeIssue({ number: 5 })]);
    const forge = fakeForge({ issues: [[makeIssue({ number: 5, state: "CLOSED" })]] });
    const syncer = syncerWith(db, forge);

    const result = await syncer.syncRepo(REPO);

    expect(result).toEqual({ repo: REPO, full: false, upserted: 1, closed: 0 });
    expect(forge.issues.mock.calls[0]?.[1]).toMatchObject({
      since: "2026-05-01T10:58:00.000Z",
      states: "all",
    });
    expect(cachedIssue(db, REPO, 5)?.state).toBe("CLOSED");
    expect(db.getSyncState(REPO)?.lastFullSyncAt).toBe("2026-05-01T11:00:00.000Z");
  });

  it("syncs pull requests from the same overlapping since", async () => {
    db.setSyncState(REPO, {
      lastSyncAt: "2026-05-01T11:00:00.000Z",
      lastFullSyncAt: "2026-05-01T11:00:00.000Z",
    });
    const pull = makeIssue({ number: 20, kind: "pr", linked: [{ repo: REPO, number: 1 }] });
    const forge = fakeForge({ pulls: [[pull]] });
    const syncer = syncerWith(db, forge);

    expect(await syncer.syncRepo(REPO)).toMatchObject({ upserted: 1 });
    expect(forge.pulls.mock.calls).toEqual([
      [REPO, { since: "2026-05-01T10:58:00.000Z", states: "all" }],
    ]);
    expect(cachedIssue(db, REPO, 20)).toMatchObject({
      kind: "pr",
      linked: [{ repo: REPO, number: 1 }],
    });
  });

  it("keeps open pull requests open on a full sync", async () => {
    const forge = fakeForge({
      issues: [issues(1)],
      pulls: [[makeIssue({ number: 2, kind: "pr" })]],
    });
    const syncer = syncerWith(db, forge);
    expect(await syncer.syncRepo(REPO)).toMatchObject({ full: true, upserted: 2, closed: 0 });
    expect(cachedIssue(db, REPO, 2)?.state).toBe("OPEN");
  });

  it("refreshes the status of every open PR, also those an incremental sync did not page", async () => {
    db.setSyncState(REPO, {
      lastSyncAt: "2026-05-01T11:00:00.000Z",
      lastFullSyncAt: "2026-05-01T11:00:00.000Z",
    });
    db.upsertIssues([makeIssue({ number: 7, kind: "pr" }), makeIssue({ number: 8 })]);
    const forge = fakeForge({ conflicting: [7] });

    await syncerWith(db, forge).syncRepo(REPO);

    expect(cachedIssue(db, REPO, 7)?.statuses).toEqual(["is:conflicting"]);
    expect(forge.pullStatuses.mock.calls).toEqual([[REPO, [7]]]);
  });

  it("reads the relations of every open issue on an incremental sync, page by page", async () => {
    db.setSyncState(REPO, {
      lastSyncAt: "2026-05-01T11:00:00.000Z",
      lastFullSyncAt: "2026-05-01T11:00:00.000Z",
    });
    db.upsertIssues(issues(1, 2));
    const blocker = { repo: "acme/lib", number: 9, state: "OPEN" as const };
    const none = { total: 0, completed: 0, percent: 0 };
    const half = { total: 2, completed: 1, percent: 50 };
    const forge = fakeForge({
      relations: [
        [{ number: 1, parent: null, subIssues: half, blockedBy: [blocker], blockedByTotal: 1 }],
        [{ number: 2, parent: blocker, subIssues: none, blockedBy: [], blockedByTotal: 0 }],
      ],
    });

    await syncerWith(db, forge).syncRepo(REPO);

    expect(cachedIssue(db, REPO, 1)).toMatchObject({
      subIssues: half,
      blockedBy: [blocker],
      blockedByTotal: 1,
    });
    expect(cachedIssue(db, REPO, 2)?.parent).toEqual(blocker);
  });

  it("reads no relations on a full sync, whose pages carry them", async () => {
    const forge = fakeForge({ issues: [issues(1)] });
    await syncerWith(db, forge).syncRepo(REPO);
    expect(forge.relations).not.toHaveBeenCalled();
  });

  /** Cached open PRs and a recent sync, so the next one is incremental and keeps them open. */
  const openPulls = (count: number) => {
    db.setSyncState(REPO, {
      lastSyncAt: "2026-05-01T11:00:00.000Z",
      lastFullSyncAt: "2026-05-01T11:00:00.000Z",
    });
    db.upsertIssues(
      Array.from({ length: count }, (_, i) => makeIssue({ number: i + 1, kind: "pr" })),
    );
  };

  it("stores every page of PR statuses", async () => {
    openPulls(2);
    const forge = fakeForge();
    forge.pullStatuses.mockImplementationOnce(async function* () {
      yield {
        statuses: [{ number: 1, statuses: ["is:conflicting"] }],
        hasNextPage: true,
        rateRemaining: 5000,
      };
      yield {
        statuses: [{ number: 2, statuses: ["is:conflicting"] }],
        hasNextPage: false,
        rateRemaining: 5000,
      };
    });
    await syncerWith(db, forge).syncRepo(REPO);
    expect(cachedIssue(db, REPO, 1)?.statuses).toEqual(["is:conflicting"]);
    expect(cachedIssue(db, REPO, 2)?.statuses).toEqual(["is:conflicting"]);
  });

  it("keeps the last known rate limit through pages that report none", async () => {
    const forge = fakeForge();
    forge.pulls.mockImplementation(() => pagesOf({ ...EMPTY_PAGE, rateRemaining: null }));
    forge.ciBranches.mockImplementation(() =>
      pagesOf({ branches: [], hasNextPage: false, rateRemaining: null }),
    );
    const syncer = syncerWith(db, forge);
    await syncer.syncRepo(REPO);
    expect(syncer.status().rateRemaining).toBe(5000);
  });

  it("aborts between PR status pages when the rate limit is nearly gone", async () => {
    openPulls(2);
    const forge = fakeForge();
    forge.pullStatuses.mockImplementationOnce(async function* () {
      yield {
        statuses: [{ number: 1, statuses: ["is:conflicting"] }],
        hasNextPage: true,
        rateRemaining: 50,
      };
      throw new Error("a second status page");
    });
    const syncer = syncerWith(db, forge);
    await expect(syncer.syncRepo(REPO)).rejects.toThrow(/rate limit/);
    expect(cachedIssue(db, REPO, 1)?.statuses).toEqual(["is:conflicting"]);
    expect(cachedIssue(db, REPO, 2)?.statuses).toEqual([]);
    expect(syncer.status().rateRemaining).toBe(50);
  });

  it("reads jobs of the listed branches and replaces the cached ones", async () => {
    db.setCiJobs(REPO, [makeJob({ name: "lint", branch: "old" })]);
    const branches = [
      { name: "main", suites: true },
      { name: "feat/x", suites: false },
    ];
    const job = makeJob({ name: "lint", branch: "feat/x" });
    const forge = fakeForge({ branches: [branches], jobs: [job] });

    await syncerWith(db, forge).syncRepo(REPO);

    expect(forge.ciJobs.mock.calls).toEqual([[REPO, branches]]);
    expect(db.listCiJobs([REPO])).toEqual([job]);
  });

  it("reads the jobs of the CI branches on every page", async () => {
    const [first, second, third] = ciBranches(3);
    const forge = fakeForge({ branches: [[first], [second], [third]] });
    await syncerWith(db, forge).syncRepo(REPO);
    expect(forge.ciJobs.mock.calls).toEqual([[REPO, [first, second, third]]]);
  });

  it("stores the jobs of every page", async () => {
    const jobs = [makeJob({ name: "lint", branch: "b1" }), makeJob({ name: "lint", branch: "b2" })];
    const forge = fakeForge({ branches: [ciBranches(2)] });
    forge.ciJobs.mockImplementationOnce(async function* () {
      yield { jobs: jobs.slice(0, 1), failed: [], hasNextPage: true, rateRemaining: 5000 };
      yield { jobs: jobs.slice(1), failed: [], hasNextPage: false, rateRemaining: 5000 };
    });
    await syncerWith(db, forge).syncRepo(REPO);
    expect(db.listCiJobs([REPO])).toEqual(jobs);
  });

  it("aborts between CI branch pages when the rate limit is nearly gone", async () => {
    // No branch is watched, so only the page that follows makes the sync abort.
    const forge = fakeForge();
    forge.ciBranches.mockImplementationOnce(async function* () {
      yield { branches: [], hasNextPage: true, rateRemaining: 50 };
      throw new Error("a second branch page");
    });
    await expect(syncerWith(db, forge).syncRepo(REPO)).rejects.toThrow(/rate limit/);
  });

  it("aborts before the CI job queries when the rate limit is nearly gone", async () => {
    const forge = fakeForge({ remaining: 50, branches: [ciBranches(1)] });
    await expect(syncerWith(db, forge).syncRepo(REPO)).rejects.toThrow(/rate limit/);
    expect(forge.ciJobs).not.toHaveBeenCalled();
  });

  it("finishes on a low rate limit when no CI branch needs a job query", async () => {
    await syncerWith(db, fakeForge({ remaining: 50 })).syncRepo(REPO);
    expect(db.getSyncState(REPO)?.lastSyncAt).toBe(now.toISOString());
  });

  it("aborts between CI job pages when the rate limit is nearly gone", async () => {
    const cached = makeJob({ name: "lint", branch: "old" });
    db.setCiJobs(REPO, [cached]);
    const forge = fakeForge({ branches: [ciBranches(1)] });
    forge.ciJobs.mockImplementationOnce(async function* () {
      yield { jobs: [], failed: [], hasNextPage: true, rateRemaining: 50 };
      throw new Error("a second job page");
    });
    const syncer = syncerWith(db, forge);
    await expect(syncer.syncRepo(REPO)).rejects.toThrow(/rate limit/);
    expect(db.listCiJobs([REPO])).toEqual([cached]);
    expect(syncer.status().rateRemaining).toBe(50);
  });

  it("keeps the cached jobs of a branch the job query failed on and finishes", async () => {
    const cached = makeJob({ name: "lint", branch: "feat/x" });
    db.setCiJobs(REPO, [cached, { ...cached, branch: "old" }]);
    const forge = fakeForge({
      branches: [[{ name: "feat/x", suites: false }]],
      failed: ["feat/x"],
    });
    await syncerWith(db, forge).syncRepo(REPO);
    expect(db.listCiJobs([REPO])).toEqual([cached]);
    expect(db.getSyncState(REPO)?.lastSyncAt).toBe(now.toISOString());
  });

  it("keeps a PR's status when a page upserts it again", async () => {
    db.upsertIssues([makeIssue({ number: 7, kind: "pr" })]);
    db.setPullStatuses(REPO, [{ number: 7, statuses: ["is:conflicting", "is:unanswered"] }]);
    db.upsertIssues([makeIssue({ number: 7, kind: "pr", title: "renamed" })]);
    expect(cachedIssue(db, REPO, 7)).toMatchObject({
      title: "renamed",
      statuses: ["is:conflicting", "is:unanswered"],
    });
  });

  it("falls back to a full sync when the last one is older than a day", async () => {
    db.setSyncState(REPO, {
      lastSyncAt: "2026-04-29T11:00:00.000Z",
      lastFullSyncAt: "2026-04-29T11:00:00.000Z",
    });
    const forge = fakeForge();
    await syncerWith(db, forge).syncRepo(REPO);
    expect(forge.issues.mock.calls[0]?.[1]).toMatchObject({ since: null, states: "open" });
  });

  it("keeps a repo's error in its sync state alone, clears the in-flight flag and bumps the version", async () => {
    const syncer = syncerWith(db, fakeForge({ broken: new Set([REPO]) }));
    await expect(syncer.syncRepo(REPO)).rejects.toThrow("boom");
    expect(db.getSyncState(REPO)?.lastError).toBe("boom");
    expect(syncer.status()).toMatchObject({
      version: 1,
      lastError: null,
      inFlight: [],
    });
  });

  it("tells one server start from the next", () => {
    const first = syncerWith(db, fakeForge()).status().boot;
    expect(syncerWith(db, fakeForge()).status().boot).not.toBe(first);
  });

  it("numbers each status in the order it was taken", () => {
    const syncer = syncerWith(db, fakeForge());
    const first = syncer.status().seq;
    expect(syncer.status().seq).toBeGreaterThan(first);
  });

  it("refuses to overlap a running sync of the same repo", async () => {
    const gate = Promise.withResolvers<IssuesPage>();
    const forge = fakeForge();
    forge.issues.mockReturnValueOnce(pagesOf(gate.promise));
    const syncer = syncerWith(db, forge);
    const running = syncer.syncRepo(REPO);
    await expect(syncer.syncRepo(REPO)).rejects.toBeInstanceOf(SyncBusyError);
    await expect(syncer.syncAll([REPO])).resolves.toBeUndefined();
    expect(syncer.status()).toMatchObject({ runs: 1, version: 0 });
    gate.resolve(EMPTY_PAGE);
    await expect(running).resolves.toMatchObject({ upserted: 0 });
    expect(syncer.status().inFlight).toEqual([]);
  });

  it("keeps a sync-all's early failure past a later success and counts the run", async () => {
    const syncer = syncerWith(db, fakeForge({ broken: new Set(["acme/bad"]) }));
    await syncer.syncAll(["acme/bad", REPO]);
    expect(db.getSyncState(REPO)?.lastSyncAt).not.toBeNull();
    expect(syncer.status()).toMatchObject({ runs: 1, lastError: "acme/bad: boom" });
  });

  it("adds a sync-all's repos to the running one, keeping their full flag", async () => {
    const gate = Promise.withResolvers<IssuesPage>();
    const forge = fakeForge();
    forge.issues.mockReturnValueOnce(pagesOf(gate.promise));
    db.setSyncState("acme/other", {
      lastSyncAt: "2026-05-01T11:00:00.000Z",
      lastFullSyncAt: "2026-05-01T11:00:00.000Z",
    });
    const syncer = syncerWith(db, forge, {
      config: () => ConfigSchema.parse({ repos: [REPO, "acme/other"] }),
    });
    const first = syncer.syncAll([REPO]);
    await vi.waitFor(() => expect(syncer.status().inFlight).toContain(REPO));
    expect(syncer.start({ repos: ["acme/other"], full: true, stale: false })).toBe(1);
    expect(syncer.status()).toMatchObject({ inFlight: [REPO], queued: ["acme/other"] });
    gate.resolve(EMPTY_PAGE);
    await first;
    expect(syncer.status()).toMatchObject({ runs: 1, inFlight: [], queued: [] });
    expect(syncer.start({ repos: [], full: false, stale: false })).toBe(2);
    await syncer.syncAll([]);
    expect(
      forge.issues.mock.calls
        .filter(([repo]) => repo === "acme/other")
        .map(([, options]) => options.since),
    ).toContain(null);
  });

  it("syncs a repo once when a request names it while the run syncs it", async () => {
    const gate = Promise.withResolvers<IssuesPage>();
    const forge = fakeForge();
    forge.issues.mockReturnValueOnce(pagesOf(gate.promise));
    const syncer = syncerWith(db, forge);
    const run = syncer.syncAll([REPO]);
    await vi.waitFor(() => expect(syncer.status().inFlight).toContain(REPO));
    syncer.start({ repos: [REPO], full: false, stale: false });
    expect(syncer.status().queued).toEqual([]);
    gate.resolve(EMPTY_PAGE);
    await run;
    expect(forge.repoLabels).toHaveBeenCalledTimes(1);
  });

  it("syncs a repo again in full when a full request names it during an incremental sync", async () => {
    const gate = Promise.withResolvers<IssuesPage>();
    const forge = fakeForge();
    forge.issues.mockReturnValueOnce(pagesOf(gate.promise));
    db.setSyncState(REPO, {
      lastSyncAt: "2026-05-01T11:00:00.000Z",
      lastFullSyncAt: "2026-05-01T11:00:00.000Z",
    });
    const syncer = syncerWith(db, forge);
    const run = syncer.syncAll([REPO]);
    await vi.waitFor(() => expect(syncer.status().inFlight).toContain(REPO));
    syncer.start({ repos: [REPO], full: true, stale: false });
    syncer.start({ repos: [REPO], full: true, stale: false });
    gate.resolve(EMPTY_PAGE);
    await run;
    expect(forge.issues.mock.calls.map(([, options]) => options.since)).toEqual([
      "2026-05-01T10:58:00.000Z",
      null,
    ]);
  });

  it("syncs a repo once when a full request names it during its first, full sync", async () => {
    const gate = Promise.withResolvers<IssuesPage>();
    const forge = fakeForge();
    forge.issues.mockReturnValueOnce(pagesOf(gate.promise));
    const syncer = syncerWith(db, forge);
    const run = syncer.syncAll([REPO]);
    await vi.waitFor(() => expect(syncer.status().inFlight).toContain(REPO));
    syncer.start({ repos: [REPO], full: true, stale: false });
    expect(syncer.status().queued).toEqual([]);
    gate.resolve(EMPTY_PAGE);
    await run;
    expect(forge.repoLabels).toHaveBeenCalledTimes(1);
  });

  it("reports each repo's last sync and error in the status", async () => {
    db.setSyncState("acme/bad", { lastError: "boom" });
    const syncer = syncerWith(db, fakeForge());
    await syncer.syncRepo(REPO);
    expect(syncer.status().repos).toEqual({
      "acme/bad": { lastSyncAt: null, lastError: "boom" },
      [REPO]: { lastSyncAt: now.toISOString(), lastError: null },
    });
  });

  it("aborts when the rate limit is nearly gone and more pages remain", async () => {
    const syncer = syncerWith(db, fakeForge({ issues: [issues(1), issues(2)], remaining: 50 }));
    await expect(syncer.syncRepo(REPO)).rejects.toThrow(/rate limit/);
    expect(cachedIssue(db, REPO, 1)).not.toBeNull();
    expect(cachedIssue(db, REPO, 2)).toBeNull();
  });

  it("aborts between PR pages when the rate limit is nearly gone", async () => {
    const forge = fakeForge();
    forge.pulls.mockImplementationOnce(() =>
      pageThenFail({
        issues: [makeIssue({ number: 1, kind: "pr" })],
        hasNextPage: true,
        rateRemaining: 50,
      }),
    );
    const syncer = syncerWith(db, forge);
    await expect(syncer.syncRepo(REPO)).rejects.toThrow(/rate limit/);
    expect(cachedIssue(db, REPO, 1)).not.toBeNull();
    expect(cachedIssue(db, REPO, 2)).toBeNull();
  });

  it("aborts between pages of closed items when the rate limit is nearly gone", async () => {
    const forge = fakeForge();
    forge.issues.mockImplementation((_, { states }) =>
      states === "closed"
        ? pageThenFail({ issues: issues(1), hasNextPage: true, rateRemaining: 50 })
        : pagesOf(EMPTY_PAGE),
    );
    const syncer = syncerWith(db, forge, { config: closedWindow(7) });
    await expect(syncer.syncRepo(REPO)).rejects.toThrow(/rate limit/);
    expect(cachedIssue(db, REPO, 1)).not.toBeNull();
    expect(cachedIssue(db, REPO, 2)).toBeNull();
  });

  it("aborts between relations pages when the rate limit is nearly gone", async () => {
    db.setSyncState(REPO, {
      lastSyncAt: "2026-05-01T11:00:00.000Z",
      lastFullSyncAt: "2026-05-01T11:00:00.000Z",
    });
    db.upsertIssues(issues(1, 2));
    const parent = { repo: "acme/lib", number: 9, state: "OPEN" as const };
    const forge = fakeForge();
    forge.relations.mockImplementationOnce(() =>
      pageThenFail({
        relations: [
          {
            number: 1,
            parent,
            subIssues: { total: 0, completed: 0, percent: 0 },
            blockedBy: [],
            blockedByTotal: 0,
          },
        ],
        hasNextPage: true,
        rateRemaining: 50,
      }),
    );
    const syncer = syncerWith(db, forge);
    await expect(syncer.syncRepo(REPO)).rejects.toThrow(/rate limit/);
    expect(cachedIssue(db, REPO, 1)?.parent).toEqual(parent);
    expect(cachedIssue(db, REPO, 2)?.parent).toBeNull();
  });

  it("aborts between pages of issues by number when the rate limit is nearly gone", async () => {
    const forge = fakeForge({ pulls: [[makeIssue({ number: 11, ...closes(REPO, 5) })]] });
    forge.issuesByNumber.mockImplementationOnce(() =>
      pageThenFail({ issues: issues(5), hasNextPage: true, rateRemaining: 50 }),
    );
    await expect(syncerWith(db, forge).syncRepo(REPO)).rejects.toThrow(/rate limit/);
    expect(cachedIssue(db, REPO, 5)).not.toBeNull();
    expect(cachedIssue(db, REPO, 6)).toBeNull();
  });

  it("fetches the viewer once and exposes it in the status", async () => {
    const forge = fakeForge();
    const syncer = syncerWith(db, forge);
    expect(syncer.status().viewer).toBeNull();
    expect(await syncer.viewer()).toBe("me");
    expect(await syncer.viewer()).toBe("me");
    expect(forge.viewer).toHaveBeenCalledTimes(1);
    expect(syncer.status().viewer).toBe("me");
  });

  describe("on a backend switch", () => {
    let backend: "github" | "gitlab";
    const switchable = () => ConfigSchema.parse({ repos: [REPO], backend });

    beforeEach(() => {
      backend = "github";
    });

    it("drops the viewer and rate limit the old forge reported", async () => {
      const github = fakeForge();
      const gitlab = fakeForge();
      gitlab.viewer.mockResolvedValue("lab-me");
      gitlab.pulls.mockImplementation(() => pagesOf({ ...EMPTY_PAGE, rateRemaining: null }));
      const syncer = syncerWith(db, github, { forges: { github, gitlab }, config: switchable });
      await syncer.viewer();
      await syncer.syncRepo(REPO);
      backend = "gitlab";
      expect(await syncer.viewer()).toBe("lab-me");
      expect(syncer.status()).toMatchObject({ viewer: "lab-me", rateRemaining: null });
    });

    /** A syncer on github whose first issues page switches the config to gitlab and returns `page`. */
    const switchingMidSync = (page: IssuesPage) => {
      const github = fakeForge();
      const gitlab = fakeForge();
      const syncer = syncerWith(db, github, { forges: { github, gitlab }, config: switchable });
      github.issues.mockImplementationOnce(async function* () {
        backend = "gitlab";
        await syncer.viewer();
        yield page;
      });
      return { github, gitlab, syncer };
    };

    it("keeps a late page of the old forge out of the rate limit", async () => {
      const { syncer } = switchingMidSync(EMPTY_PAGE);
      await syncer.syncRepo(REPO);
      expect(syncer.status().rateRemaining).toBeNull();
    });

    it("aborts a sync of the old forge when its rate limit runs low", async () => {
      const { syncer } = switchingMidSync({
        ...EMPTY_PAGE,
        hasNextPage: true,
        rateRemaining: 1,
      });
      await expect(syncer.syncRepo(REPO)).rejects.toThrow("rate limit nearly exhausted");
      expect(syncer.status().rateRemaining).toBeNull();
    });

    it("finishes a running sync on the forge it started with", async () => {
      const { github, gitlab, syncer } = switchingMidSync(EMPTY_PAGE);
      await syncer.syncRepo(REPO);
      expect(github.pulls).toHaveBeenCalled();
      expect(github.repoLabels).toHaveBeenCalled();
      expect(gitlab.pulls).not.toHaveBeenCalled();
      expect(gitlab.repoLabels).not.toHaveBeenCalled();
    });

    it("drops what the old forge cached for a kept repo, then syncs it in full", async () => {
      const github = fakeForge({
        issues: [[makeIssue({ number: 1 }), makeIssue({ number: 3, state: "CLOSED" })]],
        branches: [ciBranches(1)],
        jobs: [makeJob({ name: "test", branch: "b1" })],
      });
      const gitlab = fakeForge({ pulls: [[makeIssue({ number: 7, kind: "pr" })]] });
      gitlab.repoLabels.mockResolvedValue([]);
      const syncer = syncerWith(db, github, { forges: { github, gitlab }, config: switchable });
      await syncer.syncRepo(REPO);
      backend = "gitlab";

      const result = await syncer.syncRepo(REPO);

      expect(result).toMatchObject({ full: true, closed: 0 });
      expect(gitlab.pulls.mock.calls[0]?.[1]).toMatchObject({ since: null, states: "open" });
      expect(db.listIssues([REPO]).map(({ number }) => number)).toEqual([7]);
      expect(db.getSyncState(REPO)?.backend).toBe("gitlab");
    });

    it("drops what an unfinished sync cached once the backend switches back", async () => {
      const github = fakeForge({ issues: [issues(1)] });
      const gitlab = fakeForge();
      gitlab.pulls.mockReturnValueOnce(
        pagesOf(
          { ...EMPTY_PAGE, issues: [makeIssue({ number: 7, kind: "pr" })], hasNextPage: true },
          // Never settles, as when the process stops partway through a sync.
          Promise.withResolvers<IssuesPage>().promise,
        ),
      );
      const deps = { forges: { github, gitlab }, config: switchable };
      await syncerWith(db, github, deps).syncRepo(REPO);
      backend = "gitlab";
      void syncerWith(db, github, deps).syncRepo(REPO);
      await vi.waitFor(() => expect(cachedIssue(db, REPO, 7)).not.toBeNull());
      backend = "github";

      await syncerWith(db, github, deps).syncRepo(REPO);

      expect(db.listIssues([REPO]).map(({ number }) => number)).toEqual([1]);
    });

    it("claims another repo's cache before it adds a parent issue there", async () => {
      db.upsertIssues([makeIssue({ number: 9, repo: "acme/lib" })]);
      db.setSyncState("acme/lib", { backend: "gitlab", lastSyncAt: now.toISOString() });
      const github = fakeForge({
        pulls: [[makeIssue({ number: 10, kind: "pr", linked: [{ repo: "acme/lib", number: 3 }] })]],
        known: [makeIssue({ number: 3, repo: "acme/lib", state: "CLOSED" })],
      });
      await syncerWith(db, github, {
        config: () => ConfigSchema.parse({ repos: [REPO, "acme/lib"] }),
      }).syncRepo(REPO);

      expect(db.listIssues(["acme/lib"]).map(({ number }) => number)).toEqual([3]);
      expect(db.getSyncState("acme/lib")).toMatchObject({ backend: "github", lastSyncAt: null });
    });

    it("keeps the cache of a repo whose sync fails on the same backend", async () => {
      const github = fakeForge({ issues: [issues(1)] });
      const syncer = syncerWith(db, github, { config: switchable });
      await syncer.syncRepo(REPO);
      github.issues.mockImplementationOnce(() => {
        throw new Error("boom");
      });

      await expect(syncer.syncRepo(REPO)).rejects.toThrow("boom");

      expect(db.listIssues([REPO]).map(({ number }) => number)).toEqual([1]);
      expect(db.getSyncState(REPO)).toMatchObject({ backend: "github", lastError: "boom" });
    });
  });
});

const FRESH = "2026-05-01T11:56:00.000Z";
const STALE = "2026-05-01T11:50:00.000Z";
const STALER = "2026-05-01T11:40:00.000Z";

const due = (attempts: Record<string, string | null>) =>
  nextDue({ repos: Object.keys(attempts), refreshMinutes: 5 }, attempts, now.getTime());

describe("nextDue", () => {
  it("picks the repo with the oldest attempt", () => {
    expect(due({ "acme/fresh": FRESH, "acme/stale": STALE, "acme/staler": STALER })).toBe(
      "acme/staler",
    );
  });

  it("picks a repo that never synced before any other", () => {
    expect(due({ "acme/stale": STALE, "acme/new": null })).toBe("acme/new");
  });

  it("keeps config order among repos that never synced", () => {
    expect(due({ "acme/b": null, "acme/a": null })).toBe("acme/b");
  });

  it("picks nothing when no repo is older than the interval", () => {
    expect(due({ "acme/a": FRESH, "acme/b": FRESH })).toBeUndefined();
  });

  it("picks nothing within a slot of the newest attempt", () => {
    const justNow = "2026-05-01T11:59:30.000Z";
    expect(due({ "acme/stale": STALE, "acme/recent": justNow })).toBeUndefined();
  });

  it("picks nothing without repos", () => {
    expect(due({})).toBeUndefined();
  });
});

describe("Syncer.syncDue", () => {
  it("puts a repo that just failed behind the others, though its last success is older", async () => {
    const db = new Db(":memory:");
    const repos = ["acme/bad", "acme/good"];
    db.setSyncState("acme/bad", { lastSyncAt: STALER, lastError: "boom", lastAttemptAt: STALE });
    db.setSyncState("acme/good", { lastSyncAt: STALER, lastAttemptAt: STALER });
    const syncer = syncerWith(db, fakeForge(), {
      config: () => ConfigSchema.parse({ repos, refreshMinutes: 5 }),
    });
    const syncAll = vi.spyOn(syncer, "syncAll").mockResolvedValue();

    await syncer.syncDue();

    expect(syncAll.mock.calls).toEqual([[["acme/good"], { background: true }]]);
    db.close();
  });

  it("pauses once the last request is older than the idle limit, until the next one", async () => {
    const db = new Db(":memory:");
    let clock = now.getTime();
    const syncer = syncerWith(db, fakeForge(), { now: () => new Date(clock) });
    const syncAll = vi.spyOn(syncer, "syncAll").mockResolvedValue();

    clock += IDLE_PAUSE_MS + 1;
    await syncer.syncDue();
    expect(syncAll).not.toHaveBeenCalled();

    syncer.noteRequest();
    await syncer.syncDue();
    expect(syncAll.mock.calls).toEqual([[[REPO], { background: true }]]);
    db.close();
  });

  it("skips a tick while a sync-all runs", async () => {
    const db = new Db(":memory:");
    const syncer = syncerWith(db, fakeForge());
    const run = syncer.syncAll([REPO]);
    const syncAll = vi.spyOn(syncer, "syncAll");

    await syncer.syncDue();

    expect(syncAll).not.toHaveBeenCalled();
    await run;
    db.close();
  });

  it("skips a tick while a single-repo sync runs", async () => {
    const db = new Db(":memory:");
    const syncer = syncerWith(db, fakeForge());
    const run = syncer.syncRepo(REPO);
    const syncAll = vi.spyOn(syncer, "syncAll");

    await syncer.syncDue();

    expect(syncAll).not.toHaveBeenCalled();
    await run;
    db.close();
  });

  it("spreads 12 repos over a 5-minute interval, one about every 25 seconds", async () => {
    const db = new Db(":memory:");
    const repos = Array.from({ length: 12 }, (_, index) => `acme/r${index}`);
    let clock = now.getTime();
    const syncer = syncerWith(db, fakeForge(), {
      config: () => ConfigSchema.parse({ repos, refreshMinutes: 5 }),
      now: () => new Date(clock),
    });
    const synced: { repo: string; at: number }[] = [];
    vi.spyOn(syncer, "syncAll").mockImplementation(async ([repo = ""]) => {
      synced.push({ repo, at: clock });
      db.setSyncState(repo, { lastAttemptAt: new Date(clock).toISOString() });
    });

    for (; clock < now.getTime() + 2 * 300_000; clock += 5000) await syncer.syncDue();

    const gaps = synced.slice(1).map(({ at }, index) => at - (synced[index]?.at ?? 0));
    expect(new Set(gaps)).toEqual(new Set([25_000]));
    expect(synced.map(({ repo }) => repo)).toEqual([...repos, ...repos]);
    db.close();
  });

  it("leaves a user run's failure in place when a background run ends", async () => {
    const db = new Db(":memory:");
    const syncer = syncerWith(db, fakeForge({ broken: new Set(["acme/bad"]) }), {
      config: () => ConfigSchema.parse({ repos: ["acme/bad", REPO], refreshMinutes: 5 }),
      now: () => new Date(now.getTime() + (db.getSyncState("acme/bad") ? 200_000 : 0)),
    });
    await syncer.syncAll(["acme/bad"]);

    await syncer.syncDue();

    expect(db.getSyncState(REPO)?.lastSyncAt).not.toBeNull();
    expect(syncer.status()).toMatchObject({ runs: 2, lastError: "acme/bad: boom" });
    db.close();
  });

  it("drops a user run's failure once a background sync recovers that repo", async () => {
    const db = new Db(":memory:");
    const broken = new Set(["acme/bad", "acme/worse"]);
    let clock = now.getTime();
    const syncer = syncerWith(db, fakeForge({ broken }), {
      config: () => ConfigSchema.parse({ repos: ["acme/bad", "acme/worse"], refreshMinutes: 5 }),
      now: () => new Date(clock),
    });
    await syncer.syncAll(["acme/bad", "acme/worse"]);
    expect(syncer.status().lastError).toBe("acme/bad: boom; acme/worse: boom");
    broken.clear();

    clock += 300_000;
    await syncer.syncDue();
    expect(syncer.status().lastError).toBe("acme/worse: boom");

    clock += 300_000;
    await syncer.syncDue();
    expect(syncer.status().lastError).toBeNull();
    db.close();
  });

  it("reports no failure for a repo a later pass of the same run recovers", async () => {
    const db = new Db(":memory:");
    db.setSyncState(REPO, {
      backend: "github",
      lastSyncAt: "2026-05-01T11:00:00.000Z",
      lastFullSyncAt: "2026-05-01T11:00:00.000Z",
    });
    const forge = fakeForge();
    const syncer = syncerWith(db, forge);
    forge.issues.mockImplementationOnce(() => {
      void syncer.syncAll([REPO], { full: true });
      throw new Error("boom");
    });

    await syncer.syncAll([REPO]);

    expect(syncer.status()).toMatchObject({ runs: 1, lastError: null });
    db.close();
  });

  it("reports the failure of a sync a plain request named while it ran, without a retry", async () => {
    const db = new Db(":memory:");
    const forge = fakeForge();
    const syncer = syncerWith(db, forge);
    forge.issues.mockImplementationOnce(() => {
      void syncer.syncAll([REPO]);
      throw new Error("boom");
    });

    await syncer.syncAll([REPO]);

    expect(forge.issues).toHaveBeenCalledTimes(1);
    expect(syncer.status()).toMatchObject({ runs: 1, lastError: `${REPO}: boom` });
    db.close();
  });

  it("drops a user run's failure once its repo leaves the config", async () => {
    const db = new Db(":memory:");
    let repos = ["acme/bad"];
    const syncer = syncerWith(db, fakeForge({ broken: new Set(["acme/bad"]) }), {
      config: () => ConfigSchema.parse({ repos, refreshMinutes: 5 }),
    });
    await syncer.syncAll(repos);
    repos = [REPO];

    await syncer.syncDue();

    expect(syncer.status().lastError).toBeNull();
    db.close();
  });

  it("clears its own error once it picks a repo again", async () => {
    const db = new Db(":memory:");
    let broken = true;
    const syncer = syncerWith(db, fakeForge(), {
      config: () => {
        if (broken) throw new Error("bad json");
        return ConfigSchema.parse({ repos: [REPO] });
      },
    });
    await syncer.syncDue();
    expect(syncer.status().lastError).toBe("config: bad json");
    broken = false;

    await syncer.syncDue();

    expect(syncer.status().lastError).toBeNull();
    db.close();
  });

  it("records a config that fails to load and syncs nothing", async () => {
    const db = new Db(":memory:");
    const syncer = syncerWith(db, fakeForge(), {
      config: () => {
        throw new Error("bad json");
      },
    });
    const syncAll = vi.spyOn(syncer, "syncAll");

    await syncer.syncDue();

    expect(syncAll).not.toHaveBeenCalled();
    expect(syncer.status().lastError).toBe("config: bad json");
    db.close();
  });

  it("records a sync state that fails to load and syncs nothing", async () => {
    const db = new Db(":memory:");
    const syncer = syncerWith(db, fakeForge());
    vi.spyOn(db, "listSyncStates").mockImplementationOnce(() => {
      throw new Error("disk I/O error");
    });
    const syncAll = vi.spyOn(syncer, "syncAll");

    await syncer.syncDue();

    expect(syncAll).not.toHaveBeenCalled();
    expect(syncer.status().lastError).toBe("due repos: disk I/O error");
    db.close();
  });
});

describe("closedSince", () => {
  const at = new Date("2026-05-10T00:00:00Z");

  it("goes back the window's days from now", () => {
    expect(closedSince(7, at)).toBe(Date.parse("2026-05-03T00:00:00Z"));
  });

  it("keeps nothing closed for an empty window", () => {
    expect(closedSince(0, at)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("closedPlan", () => {
  const base = {
    days: 7,
    now: new Date("2026-05-10T00:00:00Z"),
    previous: Date.parse("2026-05-09T00:00:00Z"),
    filled: 7,
    forced: false,
    full: true,
  };
  const WINDOW = "2026-05-03T00:00:00.000Z";
  const LAST_SYNC = "2026-05-09T00:00:00.000Z";

  it.each([
    ["since the last sync on a daily full sync", {}, LAST_SYNC, 7],
    ["the whole window on a forced sync", { forced: true }, WINDOW, 7],
    ["the whole window when the cache holds none", { filled: null }, WINDOW, 7],
    ["the whole window once it outgrew the cache", { filled: 3 }, WINDOW, 7],
    ["the whole window on an incremental sync it outgrew", { filled: 3, full: false }, WINDOW, 7],
    [
      "nothing before the window when the last sync is older",
      { previous: Date.parse("2026-04-01T00:00:00Z") },
      WINDOW,
      7,
    ],
    ["the whole window with no last sync", { previous: null }, WINDOW, 7],
    ["since the last sync on a full sync to a shorter window", { filled: 30 }, LAST_SYNC, 7],
    [
      "nothing on an incremental sync, keeping the longer fill",
      { filled: 30, full: false },
      null,
      30,
    ],
    ["nothing for an empty window", { days: 0, filled: 30 }, null, 0],
  ])("fetches %s", (_, input, from, filled) => {
    expect(closedPlan({ ...base, ...input })).toEqual({ from, filled });
  });
});

describe("Syncer.start", () => {
  it("queues every configured repo when none are named", () => {
    const db = new Db(":memory:");
    const syncer = syncerWith(db, fakeForge());
    const syncAll = vi.spyOn(syncer, "syncAll").mockResolvedValue();

    syncer.start({ full: true, stale: false });

    expect(syncAll).toHaveBeenCalledWith([REPO], { full: true });
    db.close();
  });

  it("leaves out the repos synced within the last minute when asked for the stale ones", () => {
    const db = new Db(":memory:");
    const repos = ["acme/fresh", "acme/stale", "acme/new"];
    const syncer = syncerWith(db, fakeForge(), { config: () => ConfigSchema.parse({ repos }) });
    db.setSyncState("acme/fresh", { lastSyncAt: new Date(now.getTime() - 30_000).toISOString() });
    db.setSyncState("acme/stale", { lastSyncAt: new Date(now.getTime() - 90_000).toISOString() });
    const syncAll = vi.spyOn(syncer, "syncAll").mockResolvedValue();

    syncer.start({ full: false, stale: true });

    expect(syncAll).toHaveBeenCalledWith(["acme/stale", "acme/new"], { full: false });
    db.close();
  });

  it("leaves out the repos syncing right now when asked for the stale ones", async () => {
    const db = new Db(":memory:");
    const gate = Promise.withResolvers<IssuesPage>();
    const forge = fakeForge();
    forge.issues.mockReturnValueOnce(pagesOf(gate.promise));
    const syncer = syncerWith(db, forge);
    const running = syncer.syncRepo(REPO);

    syncer.start({ full: false, stale: true });

    expect(syncer.status().queued).toEqual([]);
    gate.resolve(EMPTY_PAGE);
    await running;
    expect(forge.repoLabels).toHaveBeenCalledTimes(1);
    db.close();
  });

  it("rejects a repo outside the config before queuing anything", () => {
    const db = new Db(":memory:");
    const syncer = syncerWith(db, fakeForge());
    const syncAll = vi.spyOn(syncer, "syncAll");

    expect(() => syncer.start({ repos: [REPO, "acme/other"], full: false, stale: false })).toThrow(
      InvalidError,
    );
    expect(syncAll).not.toHaveBeenCalled();
    db.close();
  });
});

const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const state = (lastSyncAt: string | null, lastError: string | null = null) => ({
  repo: REPO,
  backend: null,
  lastSyncAt,
  lastFullSyncAt: null,
  filledClosedDays: null,
  lastError,
  lastAttemptAt: lastSyncAt,
});

describe("staleRepos", () => {
  it.each([
    ["synced just now", state(ago(0)), []],
    ["synced exactly a minute ago", state(ago(60_000)), []],
    ["synced just over a minute ago", state(ago(60_001)), [REPO]],
    ["never synced", state(null), [REPO]],
    ["never synced and failed", state(null, "boom"), [REPO]],
    ["failed after a sync just now", state(ago(0), "boom"), [REPO]],
  ])("for a repo %s gives %j", (_, synced, expected) => {
    expect(staleRepos([REPO], [synced], now.getTime())).toEqual(expected);
  });

  it("keeps a repo without a sync state", () => {
    expect(staleRepos([REPO], [], now.getTime())).toEqual([REPO]);
  });
});
