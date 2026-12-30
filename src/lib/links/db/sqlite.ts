import { DatabaseSync } from "node:sqlite";

import type { SyncStore, ViewStore } from "../../pacts/db";
import type {
  Assignee,
  CiJob,
  FetchedIssue,
  Issue,
  IssueKind,
  IssueRef,
  IssueState,
  LabelDef,
  LabelRef,
  PullStatus,
  Relations,
  Snapshot,
  StatedRef,
} from "../../pacts/issues";
import type { SyncState } from "../../pacts/sync";

import { isPullStatusLabel } from "../../pacts/status";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS issues (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  node_id TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  url TEXT NOT NULL,
  issue_type TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT,
  labels_json TEXT NOT NULL DEFAULT '[]',
  assignees_json TEXT NOT NULL DEFAULT '[]',
  parent_repo TEXT,
  parent_number INTEGER,
  sub_total INTEGER NOT NULL DEFAULT 0,
  sub_completed INTEGER NOT NULL DEFAULT 0,
  sub_percent INTEGER NOT NULL DEFAULT 0,
  blocked_by_total INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (repo, number)
);
CREATE INDEX IF NOT EXISTS issues_repo_state ON issues (repo, state);
CREATE TABLE IF NOT EXISTS blocked_by (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  blocker_repo TEXT NOT NULL,
  blocker_number INTEGER NOT NULL,
  blocker_state TEXT NOT NULL,
  PRIMARY KEY (repo, number, blocker_repo, blocker_number)
);
CREATE TABLE IF NOT EXISTS labels (
  repo TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  description TEXT,
  PRIMARY KEY (repo, name)
);
CREATE TABLE IF NOT EXISTS sync_state (
  repo TEXT PRIMARY KEY,
  last_sync_at TEXT,
  last_full_sync_at TEXT,
  last_error TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS ci_jobs (
  repo TEXT NOT NULL,
  branch TEXT NOT NULL,
  workflow TEXT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  failed_at TEXT NOT NULL,
  authors_json TEXT NOT NULL,
  pr_json TEXT
);
CREATE INDEX IF NOT EXISTS ci_jobs_repo ON ci_jobs (repo);
`;

interface IssueRow {
  repo: string;
  number: number;
  node_id: string;
  title: string;
  state: string;
  url: string;
  issue_type: string | null;
  author: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  labels_json: string;
  assignees_json: string;
  parent_repo: string | null;
  parent_number: number | null;
  parent_state: string | null;
  sub_total: number;
  sub_completed: number;
  sub_percent: number;
  blocked_by_total: number;
  kind: string;
  linked_json: string;
  status_json: string;
  reviewers_json: string;
}

interface BlockerRow {
  repo: string;
  number: number;
  blocker_repo: string;
  blocker_number: number;
  blocker_state: string;
}

interface LabelRow {
  repo: string;
  name: string;
  color: string;
  description: string | null;
}

interface CiJobRow {
  repo: string;
  branch: string;
  workflow: string | null;
  name: string;
  url: string;
  failed_at: string;
  authors_json: string;
  assignees_json: string;
  pr_json: string | null;
}

interface SyncStateRow {
  repo: string;
  last_sync_at: string | null;
  last_full_sync_at: string | null;
  filled_closed_days: number | null;
  last_error: string | null;
  updated_at: string | null;
  backend: SyncState["backend"];
}

const toSyncState = (row: SyncStateRow): SyncState => ({
  repo: row.repo,
  backend: row.backend,
  lastSyncAt: row.last_sync_at,
  lastFullSyncAt: row.last_full_sync_at,
  filledClosedDays: row.filled_closed_days,
  lastError: row.last_error,
  lastAttemptAt: row.updated_at,
});

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function rowToIssue(row: IssueRow, blockedBy: StatedRef[]): Issue {
  return {
    kind: row.kind as IssueKind,
    repo: row.repo,
    number: row.number,
    nodeId: row.node_id,
    title: row.title,
    state: row.state as IssueState,
    url: row.url,
    issueType: row.issue_type,
    author: row.author,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
    labels: JSON.parse(row.labels_json) as LabelRef[],
    assignees: JSON.parse(row.assignees_json) as Assignee[],
    parent:
      row.parent_repo && row.parent_number !== null
        ? {
            repo: row.parent_repo,
            number: row.parent_number,
            // shortcut: a row synced before parent_state existed reads its parent as OPEN until the
            // full resync migrate() forces; remove once no database predates the column.
            state: (row.parent_state ?? "OPEN") as IssueState,
          }
        : null,
    subIssues: { total: row.sub_total, completed: row.sub_completed, percent: row.sub_percent },
    blockedBy,
    blockedByTotal: row.blocked_by_total,
    linked: JSON.parse(row.linked_json) as IssueRef[],
    reviewers: JSON.parse(row.reviewers_json) as string[],
    statuses: (JSON.parse(row.status_json) as string[]).filter(isPullStatusLabel),
  };
}

/**
 * Columns added after the first release, with their definitions. `SCHEMA` keeps the
 * first-release table; `migrate()` adds these on every database, fresh or old.
 */
const ADDED_COLUMNS = [
  ["author", "TEXT"],
  ["kind", "TEXT NOT NULL DEFAULT 'issue'"],
  ["linked_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["status_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["parent_state", "TEXT"],
  ["reviewers_json", "TEXT NOT NULL DEFAULT '[]'"],
] as const;

/** The `issues` columns holding an issue's relations, as named parameters. */
function relationColumns({ parent, subIssues, blockedByTotal }: Relations) {
  return {
    parent_repo: parent?.repo ?? null,
    parent_number: parent?.number ?? null,
    parent_state: parent?.state ?? null,
    sub_total: subIssues.total,
    sub_completed: subIssues.completed,
    sub_percent: subIssues.percent,
    blocked_by_total: blockedByTotal,
  };
}

export class Db implements SyncStore, ViewStore {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec(SCHEMA);
    this.migrate();
  }

  private columns(table: "issues" | "sync_state" | "ci_jobs"): Set<string> {
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as {
      name: string;
    }[];
    return new Set(rows.map((column) => column.name));
  }

  /** Adds missing columns; a new issue column forces a full resync to fill it. */
  private migrate(): void {
    // shortcut: drops the old starred-epics table; remove once no database predates plain epics.
    this.db.exec("DROP TABLE IF EXISTS starred_epics");
    if (!this.columns("sync_state").has("filled_closed_days")) {
      this.db.exec("ALTER TABLE sync_state ADD COLUMN filled_closed_days INTEGER");
    }
    if (!this.columns("sync_state").has("backend")) {
      // A database without the column predates GitLab, so GitHub filled it.
      this.db.exec("ALTER TABLE sync_state ADD COLUMN backend TEXT");
      this.db.exec("UPDATE sync_state SET backend = 'github'");
    }
    if (!this.columns("ci_jobs").has("assignees_json")) {
      // Each sync rewrites a repo's jobs, so the next one fills the column.
      this.db.exec("ALTER TABLE ci_jobs ADD COLUMN assignees_json TEXT NOT NULL DEFAULT '[]'");
    }
    const columns = this.columns("issues");
    const missing = ADDED_COLUMNS.filter(([name]) => !columns.has(name));
    if (missing.length === 0) return;
    this.transaction(() => {
      for (const [name, definition] of missing) {
        this.db.exec(`ALTER TABLE issues ADD COLUMN ${name} ${definition}`);
      }
      // A repo without a last sync syncs in full; its backend stays, so its rows are kept.
      this.db.exec("UPDATE sync_state SET last_sync_at = NULL");
    });
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Leaves `status_json` alone; `setPullStatuses` owns it. */
  upsertIssues(issues: FetchedIssue[]): void {
    if (issues.length === 0) return;
    const upsert = this.db.prepare(`
      INSERT INTO issues (repo, number, node_id, title, state, url, issue_type, author, created_at,
        updated_at, closed_at, labels_json, assignees_json, kind, linked_json, reviewers_json,
        parent_repo, parent_number, parent_state, sub_total, sub_completed, sub_percent,
        blocked_by_total)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        :parent_repo, :parent_number, :parent_state, :sub_total, :sub_completed, :sub_percent,
        :blocked_by_total)
      ON CONFLICT (repo, number) DO UPDATE SET
        node_id = excluded.node_id, title = excluded.title, state = excluded.state, url = excluded.url,
        issue_type = excluded.issue_type, author = excluded.author, created_at = excluded.created_at,
        updated_at = excluded.updated_at, closed_at = excluded.closed_at,
        labels_json = excluded.labels_json, assignees_json = excluded.assignees_json,
        parent_repo = excluded.parent_repo, parent_number = excluded.parent_number,
        sub_total = excluded.sub_total, sub_completed = excluded.sub_completed,
        sub_percent = excluded.sub_percent, blocked_by_total = excluded.blocked_by_total,
        kind = excluded.kind, linked_json = excluded.linked_json,
        parent_state = excluded.parent_state, reviewers_json = excluded.reviewers_json
    `);
    const writeBlockedBy = this.blockedByWriter();
    this.transaction(() => {
      for (const issue of issues) {
        upsert.run(
          relationColumns(issue),
          issue.repo,
          issue.number,
          issue.nodeId,
          issue.title,
          issue.state,
          issue.url,
          issue.issueType,
          issue.author,
          issue.createdAt,
          issue.updatedAt,
          issue.closedAt,
          JSON.stringify(issue.labels),
          JSON.stringify(issue.assignees),
          issue.kind,
          JSON.stringify(issue.linked),
          JSON.stringify(issue.reviewers),
        );
        writeBlockedBy(issue.repo, issue.number, issue.blockedBy);
      }
    });
  }

  /** A function that replaces the blockers of one issue. */
  private blockedByWriter() {
    const clear = this.db.prepare("DELETE FROM blocked_by WHERE repo = ? AND number = ?");
    const insert = this.db.prepare(
      "INSERT OR REPLACE INTO blocked_by (repo, number, blocker_repo, blocker_number, blocker_state) VALUES (?, ?, ?, ?, ?)",
    );
    return (repo: string, number: number, blockedBy: StatedRef[]) => {
      clear.run(repo, number);
      for (const blocker of blockedBy) {
        insert.run(repo, number, blocker.repo, blocker.number, blocker.state);
      }
    };
  }

  setRelations(repo: string, relations: Relations[]): void {
    const update = this.db.prepare(
      `UPDATE issues SET parent_repo = :parent_repo, parent_number = :parent_number,
         parent_state = :parent_state, sub_total = :sub_total, sub_completed = :sub_completed,
         sub_percent = :sub_percent, blocked_by_total = :blocked_by_total
       WHERE repo = ? AND number = ?`,
    );
    const writeBlockedBy = this.blockedByWriter();
    this.transaction(() => {
      for (const entry of relations) {
        const { changes } = update.run(relationColumns(entry), repo, entry.number);
        // An issue the cache lacks gets its blockers with its row, from an issue page.
        if (changes) writeBlockedBy(repo, entry.number, entry.blockedBy);
      }
    });
  }

  /** Every cached issue (any state) for the given repos. */
  listIssues(repos: string[]): Issue[] {
    if (repos.length === 0) return [];
    const rows = this.db
      .prepare(`SELECT * FROM issues WHERE repo IN (${placeholders(repos.length)})`)
      .all(...repos) as unknown as IssueRow[];
    const blockerRows = this.db
      .prepare(`SELECT * FROM blocked_by WHERE repo IN (${placeholders(repos.length)})`)
      .all(...repos) as unknown as BlockerRow[];
    const blockers = new Map<string, StatedRef[]>();
    for (const b of blockerRows) {
      const key = `${b.repo}#${b.number}`;
      const list = blockers.get(key) ?? [];
      list.push({
        repo: b.blocker_repo,
        number: b.blocker_number,
        state: b.blocker_state as IssueState,
      });
      blockers.set(key, list);
    }
    return rows.map((row) => rowToIssue(row, blockers.get(`${row.repo}#${row.number}`) ?? []));
  }

  /** After a full sync: anything still OPEN that GitHub did not list is closed. Returns the count. */
  closeMissing(repo: string, seen: Set<number>): number {
    const open = this.db
      .prepare("SELECT number FROM issues WHERE repo = ? AND state = 'OPEN'")
      .all(repo) as unknown as { number: number }[];
    const stale = open.map((r) => r.number).filter((n) => !seen.has(n));
    if (stale.length === 0) return 0;
    const close = this.db.prepare(
      "UPDATE issues SET state = 'CLOSED' WHERE repo = ? AND number = ?",
    );
    this.transaction(() => {
      for (const number of stale) close.run(repo, number);
    });
    return stale.length;
  }

  openPullNumbers(repo: string): number[] {
    const rows = this.db
      .prepare("SELECT number FROM issues WHERE repo = ? AND state = 'OPEN' AND kind = 'pr'")
      .all(repo) as unknown as { number: number }[];
    return rows.map((row) => row.number);
  }

  setPullStatuses(repo: string, statuses: PullStatus[]): void {
    const update = this.db.prepare(
      "UPDATE issues SET status_json = ? WHERE repo = ? AND number = ?",
    );
    this.transaction(() => {
      for (const s of statuses) update.run(JSON.stringify(s.statuses), repo, s.number);
    });
  }

  /** Replaces the failed CI jobs of one repo. */
  setCiJobs(repo: string, jobs: CiJob[]): void {
    const insert = this.db.prepare(
      "INSERT INTO ci_jobs (repo, branch, workflow, name, url, failed_at, authors_json, assignees_json, pr_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    this.transaction(() => {
      this.db.prepare("DELETE FROM ci_jobs WHERE repo = ?").run(repo);
      for (const job of jobs) {
        insert.run(
          repo,
          job.branch,
          job.workflow,
          job.name,
          job.url,
          job.failedAt,
          JSON.stringify(job.authors),
          JSON.stringify(job.assignees),
          job.pr && JSON.stringify(job.pr),
        );
      }
    });
  }

  snapshot(repos: string[]): Snapshot {
    return { issues: this.listIssues(repos), jobs: this.listCiJobs(repos) };
  }

  listCiJobs(repos: string[]): CiJob[] {
    if (repos.length === 0) return [];
    const rows = this.db
      .prepare(`SELECT * FROM ci_jobs WHERE repo IN (${placeholders(repos.length)})`)
      .all(...repos) as unknown as CiJobRow[];
    return rows.map((row) => ({
      repo: row.repo,
      branch: row.branch,
      workflow: row.workflow,
      name: row.name,
      url: row.url,
      failedAt: row.failed_at,
      authors: JSON.parse(row.authors_json) as string[],
      assignees: JSON.parse(row.assignees_json) as Assignee[],
      pr: row.pr_json === null ? null : (JSON.parse(row.pr_json) as CiJob["pr"]),
    }));
  }

  /** Replaces the label catalogue of one repo. */
  upsertLabels(repo: string, labels: Omit<LabelDef, "repo">[]): void {
    const insert = this.db.prepare(
      "INSERT INTO labels (repo, name, color, description) VALUES (?, ?, ?, ?)",
    );
    this.transaction(() => {
      this.db.prepare("DELETE FROM labels WHERE repo = ?").run(repo);
      for (const label of labels) insert.run(repo, label.name, label.color, label.description);
    });
  }

  listLabels(repos: string[]): LabelDef[] {
    if (repos.length === 0) return [];
    const rows = this.db
      .prepare(`SELECT * FROM labels WHERE repo IN (${placeholders(repos.length)}) ORDER BY name`)
      .all(...repos) as unknown as LabelRow[];
    return rows.map((row) => ({
      repo: row.repo,
      name: row.name,
      color: row.color,
      description: row.description,
    }));
  }

  getSyncState(repo: string): SyncState | null {
    const row = this.db.prepare("SELECT * FROM sync_state WHERE repo = ?").get(repo) as
      | SyncStateRow
      | undefined;
    return row ? toSyncState(row) : null;
  }

  listSyncStates(): SyncState[] {
    const rows = this.db.prepare("SELECT * FROM sync_state").all() as unknown as SyncStateRow[];
    return rows.map(toSyncState);
  }

  setSyncState(repo: string, patch: Partial<Omit<SyncState, "repo">>): void {
    const current = this.getSyncState(repo) ?? {
      repo,
      backend: null,
      lastSyncAt: null,
      lastFullSyncAt: null,
      filledClosedDays: null,
      lastError: null,
      lastAttemptAt: null,
    };
    const next = { ...current, ...patch };
    this.db
      .prepare(
        `INSERT INTO sync_state
           (repo, last_sync_at, last_full_sync_at, filled_closed_days, last_error, updated_at, backend)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (repo) DO UPDATE SET last_sync_at = excluded.last_sync_at,
           last_full_sync_at = excluded.last_full_sync_at,
           filled_closed_days = excluded.filled_closed_days, last_error = excluded.last_error,
           updated_at = excluded.updated_at, backend = excluded.backend`,
      )
      .run(
        repo,
        next.lastSyncAt,
        next.lastFullSyncAt,
        next.filledClosedDays,
        next.lastError,
        next.lastAttemptAt,
        next.backend,
      );
  }

  clearRepo(repo: string, backend: NonNullable<SyncState["backend"]>): void {
    this.transaction(() => {
      for (const table of ["issues", "blocked_by", "labels", "ci_jobs", "sync_state"]) {
        this.db.prepare(`DELETE FROM ${table} WHERE repo = ?`).run(repo);
      }
      this.setSyncState(repo, { backend });
    });
  }
}
