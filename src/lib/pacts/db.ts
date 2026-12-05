import type { Config } from "./config";
import type {
  Relations,
  CiJob,
  FetchedIssue,
  Issue,
  LabelDef,
  PullStatus,
  Snapshot,
} from "./issues";
import type { SyncState } from "./sync";

/** The cache the sync writes. */
export interface SyncStore {
  getSyncState(repo: string): SyncState | null;
  listSyncStates(): SyncState[];
  setSyncState(repo: string, patch: Partial<Omit<SyncState, "repo">>): void;
  /**
   * Drops the repo's issues, PRs, labels, CI jobs and sync state, and in the same step records
   * `backend` as the source of what the cache holds next.
   */
  clearRepo(repo: string, backend: Config["backend"]): void;
  upsertIssues(issues: FetchedIssue[]): void;
  /** Every cached issue and PR of the repos, in any state. */
  listIssues(repos: string[]): Issue[];
  /** After a full sync: anything still open that the forge did not list is closed. */
  closeMissing(repo: string, seen: Set<number>): number;
  /** Replaces the relations of the cached issues among `relations`. */
  setRelations(repo: string, relations: Relations[]): void;
  openPullNumbers(repo: string): number[];
  setPullStatuses(repo: string, statuses: PullStatus[]): void;
  listCiJobs(repos: string[]): CiJob[];
  setCiJobs(repo: string, jobs: CiJob[]): void;
  upsertLabels(repo: string, labels: Omit<LabelDef, "repo">[]): void;
}

/** The cache the views read. */
export interface ViewStore {
  snapshot(repos: string[]): Snapshot;
  listLabels(repos: string[]): LabelDef[];
}
