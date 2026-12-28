import type { Config, Dashboard } from "../pacts/config";
import type { SyncStore } from "../pacts/db";
import type { CiBranch, Forge, IssuesPage, PageOptions } from "../pacts/forge";
import type { SyncRequest } from "../pacts/web";

import { DAY_MS } from "../pacts/filter";
import { type CiJob, type Issue, type IssueRef, keyOf } from "../pacts/issues";
import {
  InvalidError,
  SyncBusyError,
  type SyncOptions,
  type SyncResult,
  type SyncService,
} from "../pacts/services";
import { type SyncState, type SyncStatus, syncIntervals } from "../pacts/sync";
import {
  FRESH_SYNC_MS,
  FULL_SYNC_MAX_AGE_MS,
  IDLE_PAUSE_MS,
  RATE_FLOOR,
  SINCE_OVERLAP_MS,
} from "../specs";

export interface SyncDeps {
  db: SyncStore;
  /** The forge of each backend; a sync reads the config's backend once, at its start. */
  forges: Record<Config["backend"], Forge>;
  /** Read on every use, so settings changes apply without a restart. */
  config: () => Config;
  now?: () => Date;
}

/** The longest window any dashboard shows closed items for, in days; what the cache must hold. */
export const closedDays = (config: { dashboards: Pick<Dashboard, "closedDays">[] }): number =>
  Math.max(0, ...config.dashboards.map((dashboard) => dashboard.closedDays));

/** The earliest close time, in ms, a window of `days` back from `now` keeps; Infinity for 0. */
export const closedSince = (days: number, now: Date): number =>
  days > 0 ? now.getTime() - days * DAY_MS : Number.POSITIVE_INFINITY;

export interface ClosedPlan {
  /** Where the fetch of closed items starts, as an ISO time; null fetches none. */
  from: string | null;
  /** The window, in days, the cache holds once the sync succeeds. */
  filled: number | null;
}

/**
 * The closed items a sync of a `days` window fetches. The cache holds a `filled` window up to
 * `previous`, the last sync less the overlap, in ms. A `forced` sync, or one that finds the cache
 * lacking the window, fetches the whole window; any other full sync fetches only since `previous`.
 * An incremental sync otherwise fetches closed items with the rest, so it keeps `filled`.
 */
export function closedPlan({
  days,
  now,
  previous,
  filled,
  forced,
  full,
}: {
  days: number;
  now: Date;
  previous: number | null;
  filled: number | null;
  forced: boolean;
  full: boolean;
}): ClosedPlan {
  const refill = forced || filled === null || days > filled;
  if (!refill && !full) return { from: null, filled };
  if (days === 0) return { from: null, filled: 0 };
  const start = closedSince(days, now);
  const from = refill || previous === null ? start : Math.max(start, previous);
  return { from: new Date(from).toISOString(), filled: days };
}

/**
 * What `has:pr` climbs through, by key: what the open PRs in `issues` close, and each parent
 * above that `byKey` leads to.
 */
export function abovePulls(issues: Issue[], byKey: Map<string, Issue>): Map<string, IssueRef> {
  const refs = new Map<string, IssueRef>();
  for (const pull of issues) {
    if (pull.state === "OPEN") for (const ref of pull.linked) refs.set(keyOf(ref), ref);
  }
  // A Map visits the keys its loop adds, so this climbs to the top parent.
  for (const key of refs.keys()) {
    const parent = byKey.get(key)?.parent;
    if (parent) refs.set(keyOf(parent), parent);
  }
  return refs;
}

/**
 * The issues in `repos` that `abovePulls` reaches from the PRs of `repo` and `issues` lack. A
 * parent above a lacking issue shows only once that issue is cached.
 */
function uncachedAbovePulls(issues: Issue[], repo: string, repos: string[]): IssueRef[] {
  const byKey = new Map(issues.map((issue) => [keyOf(issue), issue]));
  const own = issues.filter((issue) => issue.repo === repo);
  return [...abovePulls(own, byKey)]
    .filter(([key, ref]) => !byKey.has(key) && repos.includes(ref.repo))
    .map(([, ref]) => ref);
}

type Schedule = Pick<Config, "repos" | "refreshMinutes">;

/**
 * The repo to sync next: none within a slot of the newest attempt, a slot being the refresh
 * interval split by the repos, else the stalest due repo. Takes attempts rather than successes,
 * so a failing repo waits its turn instead of staying the stalest.
 */
export function nextDue(
  { repos, refreshMinutes }: Schedule,
  attempts: Record<string, string | null>,
  now: number,
): string | undefined {
  const ages = repos.map((repo) => ({
    repo,
    age: syncIntervals(attempts[repo] ?? null, refreshMinutes, now),
  }));
  if (Math.min(...ages.map(({ age }) => age)) < 1 / repos.length) return undefined;
  // Two repos that never synced give Infinity - Infinity, NaN, which keeps config order.
  const due = ages.filter(({ age }) => age >= 1).toSorted((a, b) => b.age - a.age);
  return due[0]?.repo;
}

/**
 * `repos` without a sync that succeeded within `FRESH_SYNC_MS` of `now`. Takes successes, unlike
 * `nextDue`, so a page load retries a failed repo the way Refresh does.
 */
export function staleRepos(repos: string[], states: SyncState[], now: number): string[] {
  const fresh = new Set(
    states
      .filter(
        ({ lastSyncAt, lastError }) =>
          lastSyncAt !== null &&
          lastError === null &&
          now - Date.parse(lastSyncAt) <= FRESH_SYNC_MS,
      )
      .map(({ repo }) => repo),
  );
  return repos.filter((repo) => !fresh.has(repo));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class Syncer implements SyncService {
  private version = 0;
  private readonly boot = crypto.randomUUID();
  /** Sync-all runs finished. */
  private runs = 0;
  private seq = 0;
  private lastSyncAt: string | null = null;
  /**
   * Failures of runs a user asked for, by repo, until that repo syncs or leaves the config. A
   * repo's own error stays in its sync state.
   */
  private readonly userErrors = new Map<string, string>();
  /** Why `syncDue` last failed to pick a repo, until it next picks one. */
  private dueError: string | null = null;
  /** The rate limit each forge last reported; a late page of a switched-away backend lands in its own entry. */
  private readonly rates = new Map<Forge, number>();
  private viewerLogin: string | null = null;
  /** The backend `viewerLogin` came from, and whose rate limit `status` shows. */
  private backend: Config["backend"] | null = null;
  /** Repos syncing now, each with whether a request forced the sync to be full. */
  private readonly inFlight = new Map<string, boolean>();
  private readonly db: SyncStore;
  private readonly forges: Record<Config["backend"], Forge>;
  private readonly config: () => Config;
  private readonly now: () => Date;
  private viewerPromise: Promise<string> | null = null;
  /** Repos the running sync-all has yet to reach, each with its `full` flag. */
  private readonly queue = new Map<string, boolean>();
  private running: Promise<void> | null = null;
  /** The running sync-all holds a user's repos, so it reports to `userErrors`. */
  private userRun = false;
  private lastRequestAt: number;

  constructor(deps: SyncDeps) {
    this.db = deps.db;
    this.forges = deps.forges;
    this.config = deps.config;
    this.now = deps.now ?? (() => new Date());
    this.lastRequestAt = this.now().getTime();
  }

  noteRequest(): void {
    this.lastRequestAt = this.now().getTime();
  }

  status(): SyncStatus {
    return {
      version: this.version,
      boot: this.boot,
      runs: this.runs,
      seq: ++this.seq,
      lastSyncAt: this.lastSyncAt,
      lastError: [...this.userErrors.values(), this.dueError].filter(Boolean).join("; ") || null,
      rateRemaining: this.backend ? (this.rates.get(this.forges[this.backend]) ?? null) : null,
      inFlight: [...this.inFlight.keys()],
      queued: [...this.queue.keys()],
      repos: Object.fromEntries(
        this.db
          .listSyncStates()
          .map(({ repo, lastSyncAt, lastError }) => [repo, { lastSyncAt, lastError }]),
      ),
      viewer: this.viewerLogin,
    };
  }

  /** The forge of the configured backend; a new backend drops what the old one reported. */
  private forge(backend: Config["backend"]): Forge {
    if (backend !== this.backend) {
      this.backend = backend;
      this.viewerPromise = null;
      this.viewerLogin = null;
      this.rates.delete(this.forges[backend]);
    }
    return this.forges[backend];
  }

  /** Login behind the token, fetched once per backend; a failure is retried on the next call. */
  viewer(): Promise<string> {
    let forge: Forge;
    try {
      forge = this.forge(this.config().backend);
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.viewerPromise) return this.viewerPromise;
    const promise: Promise<string> = forge.viewer().then(
      (login) => {
        if (this.viewerPromise === promise) this.viewerLogin = login;
        return login;
      },
      (error: unknown) => {
        if (this.viewerPromise === promise) this.viewerPromise = null;
        throw error;
      },
    );
    this.viewerPromise = promise;
    return promise;
  }

  /**
   * Adds `repos` to the running sync-all, or starts one; resolves when that run ends. A repo
   * syncing now is left out unless the call asks for a full sync and that sync is incremental.
   * A run syncs one repo at a time and ends with every failure it met in `lastError`, unless
   * only `background` calls fed it; each stays until its repo syncs. Never rejects.
   */
  syncAll(repos: string[], options: SyncOptions & { background?: boolean } = {}): Promise<void> {
    const full = Boolean(options.full);
    for (const repo of repos) {
      if (this.inFlight.has(repo) && (!full || this.inFlight.get(repo))) continue;
      this.queue.set(repo, full || Boolean(this.queue.get(repo)));
    }
    this.userRun ||= !options.background;
    // Deferred a tick, so a run that finds the queue empty ends after `running` is set.
    this.running ??= Promise.resolve().then(() => this.drainQueue());
    return this.running;
  }

  start({ repos, full, stale }: SyncRequest): number {
    const configured = this.config().repos;
    const unknown = repos?.filter((repo) => !configured.includes(repo)) ?? [];
    if (unknown.length > 0) throw new InvalidError(`not configured: ${unknown.join(", ")}`);
    const run = this.runs + 1;
    const wanted = repos ?? configured;
    const queued = stale
      ? staleRepos(wanted, this.db.listSyncStates(), this.now().getTime())
      : wanted;
    void this.syncAll(queued, { full });
    return run;
  }

  async syncDue(): Promise<void> {
    if (this.running || this.inFlight.size > 0) return;
    if (this.now().getTime() - this.lastRequestAt > IDLE_PAUSE_MS) return;
    let config: Config;
    try {
      config = this.config();
    } catch (error) {
      this.dueError = `config: ${errorMessage(error)}`;
      return;
    }
    let repo: string | undefined;
    try {
      const attempts = Object.fromEntries(
        this.db.listSyncStates().map((state) => [state.repo, state.lastAttemptAt]),
      );
      repo = nextDue(config, attempts, this.now().getTime());
    } catch (error) {
      this.dueError = `due repos: ${errorMessage(error)}`;
      return;
    }
    this.dueError = null;
    // No sync will clear a repo gone from the config.
    for (const failed of this.userErrors.keys()) {
      if (!config.repos.includes(failed)) this.userErrors.delete(failed);
    }
    if (repo) await this.syncAll([repo], { background: true });
  }

  private async drainQueue(): Promise<void> {
    const errors = new Map<string, string>();
    try {
      // A Map iterator also visits the repos added while the run goes.
      for (const [repo, full] of this.queue) {
        this.queue.delete(repo);
        if (this.inFlight.has(repo)) continue;
        try {
          await this.syncRepo(repo, { full });
          errors.delete(repo);
        } catch (error) {
          errors.set(repo, `${repo}: ${errorMessage(error)}`);
        }
      }
    } finally {
      if (this.userRun) for (const [repo, error] of errors) this.userErrors.set(repo, error);
      this.userRun = false;
      this.runs += 1;
      this.running = null;
    }
  }

  async syncRepo(repo: string, options: SyncOptions = {}): Promise<SyncResult> {
    if (this.inFlight.has(repo)) throw new SyncBusyError(repo);
    const startedAt = this.now();
    const stamp = startedAt.toISOString();
    try {
      const config = this.config();
      const { backend } = config;
      const forge = this.forge(backend);
      this.claim(repo, backend);
      const state = this.db.getSyncState(repo);
      const fullAge = state?.lastFullSyncAt
        ? startedAt.getTime() - Date.parse(state.lastFullSyncAt)
        : Number.POSITIVE_INFINITY;
      const full = Boolean(options.full) || !state?.lastSyncAt || fullAge > FULL_SYNC_MAX_AGE_MS;
      this.inFlight.set(repo, full);
      const previous = state?.lastSyncAt ? Date.parse(state.lastSyncAt) - SINCE_OVERLAP_MS : null;
      const since = full || previous === null ? null : new Date(previous).toISOString();

      const seen = new Set<number>();
      const query: Omit<PageOptions, "after"> = { since, states: full ? "open" : "all" };
      let upserted = 0;
      const plan = closedPlan({
        days: closedDays(config),
        now: startedAt,
        previous,
        filled: state?.filledClosedDays ?? null,
        forced: Boolean(options.full),
        full,
      });
      for (const method of ["issuesPage", "pullsPage"] as const) {
        upserted += await this.drain(forge, method, repo, query, seen);
        // An open-only full sync misses what closed lately, which boards still show.
        if (plan.from) {
          upserted += await this.drain(
            forge,
            method,
            repo,
            { since: plan.from, states: "closed" },
            seen,
          );
        }
      }

      const closed = full ? this.db.closeMissing(repo, seen) : 0;
      if (!full) await this.refreshRelations(forge, repo);
      upserted += await this.fetchAbovePulls(forge, repo, config);
      await this.refreshPullStatuses(forge, repo);
      await this.refreshCiJobs(forge, repo);
      this.db.upsertLabels(repo, await forge.repoLabels(repo));

      this.db.setSyncState(repo, {
        lastSyncAt: stamp,
        lastFullSyncAt: full ? stamp : (state?.lastFullSyncAt ?? null),
        filledClosedDays: plan.filled,
        lastError: null,
        lastAttemptAt: stamp,
      });
      this.lastSyncAt = stamp;
      this.userErrors.delete(repo);
      return { repo, full, upserted, closed };
    } catch (error) {
      this.db.setSyncState(repo, { lastError: errorMessage(error), lastAttemptAt: stamp });
      throw error;
    } finally {
      this.inFlight.delete(repo);
      this.version += 1;
    }
  }

  /**
   * Records `backend` as the source of the repo's cache before a row is written there, dropping
   * what another backend left: its rows share only the repo path and the numbers with this one's.
   */
  private claim(repo: string, backend: Config["backend"]): void {
    if (this.db.getSyncState(repo)?.backend !== backend) this.db.clearRepo(repo, backend);
  }

  /**
   * Upserts every page `forge[method]` returns, adding the numbers to `seen`; stops short when
   * the rate limit runs low. Returns how many issues it upserted.
   */
  private async drain(
    forge: Forge,
    method: "issuesPage" | "pullsPage",
    repo: string,
    query: Omit<PageOptions, "after">,
    seen: Set<number>,
  ): Promise<number> {
    let upserted = 0;
    await this.eachPage(
      forge,
      (after) => forge[method](repo, { ...query, after }),
      (page) => {
        this.db.upsertIssues(page.issues);
        upserted += page.issues.length;
        for (const issue of page.issues) seen.add(issue.number);
      },
    );
    return upserted;
  }

  /**
   * Passes every page of a cursor-paged query on `forge` to `take`, spending the rate limit after
   * each.
   * `followUp` tells whether other requests follow the last page.
   */
  private async eachPage<P extends Omit<IssuesPage, "issues">>(
    forge: Forge,
    fetchPage: (after: string | null) => Promise<P>,
    take: (page: P) => unknown,
    followUp: () => boolean = () => false,
  ): Promise<void> {
    let after: string | null = null;
    do {
      const page = await fetchPage(after);
      take(page);
      after = page.hasNextPage ? page.endCursor : null;
      this.spend(forge, page.rateRemaining, Boolean(after) || followUp());
    } while (after);
  }

  /**
   * Caches the issues `uncachedAbovePulls` names for `repo`, a level of parents per round, so
   * `has:pr` reaches the open issues above a closed one no page fetched. Asks for an issue once;
   * a cached row costs no request. Returns how many issues it upserted.
   */
  private async fetchAbovePulls(
    forge: Forge,
    repo: string,
    { repos, backend }: Config,
  ): Promise<number> {
    const asked = new Set<string>();
    let upserted = 0;
    for (;;) {
      const lacking = uncachedAbovePulls(this.db.listIssues(repos), repo, repos).filter(
        (ref) => !asked.has(keyOf(ref)),
      );
      if (lacking.length === 0) return upserted;
      for (const ref of lacking) asked.add(keyOf(ref));
      for (const [target, refs] of Map.groupBy(lacking, (ref) => ref.repo)) {
        const numbers = refs.map((ref) => ref.number);
        this.claim(target, backend);
        for await (const page of forge.issuesByNumber(target, numbers)) {
          this.db.upsertIssues(page.issues);
          upserted += page.issues.length;
          this.spend(forge, page.rateRemaining, page.hasNextPage);
        }
      }
    }
  }

  /**
   * Stores the relations of every open issue. A blocker, parent or sub-issue added, removed or
   * closed leaves the issue's `updatedAt` alone, so an incremental sync's pages miss it. Every
   * quick sync pays for this read: on GitHub about 1 rate-limit point per 100 issues, against
   * about 3 for full issue pages.
   */
  private async refreshRelations(forge: Forge, repo: string): Promise<void> {
    await this.eachPage(
      forge,
      (after) => forge.relationsPage(repo, after),
      (page) => this.db.setRelations(repo, page.relations),
    );
  }

  /** Stores the statuses of every open PR in the cache. */
  private async refreshPullStatuses(forge: Forge, repo: string): Promise<void> {
    for await (const page of forge.pullStatuses(repo, this.db.openPullNumbers(repo))) {
      this.db.setPullStatuses(repo, page.statuses);
      this.spend(forge, page.rateRemaining, page.hasNextPage);
    }
  }

  /**
   * Replaces the cached failed CI jobs: lists the branches whose head commit failed and the
   * default branch, then reads jobs and commit authors of those alone. A branch a query
   * failed on keeps its cached jobs.
   */
  private async refreshCiJobs(forge: Forge, repo: string): Promise<void> {
    const watched: CiBranch[] = [];
    await this.eachPage(
      forge,
      (after) => forge.ciBranchesPage(repo, after),
      (page) => watched.push(...page.branches),
      () => watched.length > 0,
    );
    const jobs: CiJob[] = [];
    const failed = new Set<string>();
    for await (const page of forge.ciJobs(repo, watched)) {
      jobs.push(...page.jobs);
      for (const name of page.failed) failed.add(name);
      this.spend(forge, page.rateRemaining, page.hasNextPage);
    }
    jobs.push(...this.db.listCiJobs([repo]).filter((job) => failed.has(job.branch)));
    this.db.setCiJobs(repo, jobs);
  }

  /**
   * Records the rate limit `forge` reports under that forge; aborts the sync when it runs low and
   * `more` requests follow.
   */
  private spend(forge: Forge, rateRemaining: number | null, more: boolean): void {
    if (rateRemaining === null) return;
    this.rates.set(forge, rateRemaining);
    if (more && rateRemaining < RATE_FLOOR) {
      throw new Error(`rate limit nearly exhausted (${rateRemaining} left), sync aborted`);
    }
  }
}
