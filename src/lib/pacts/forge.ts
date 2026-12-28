import type { CiJob, FetchedIssue, LabelDef, PullStatus, Relations } from "./issues";

export interface IssuesPage {
  issues: FetchedIssue[];
  hasNextPage: boolean;
  /** Requests the forge still allows; null when it does not say. */
  rateRemaining: number | null;
}

/** One page of a look-up of issues by number. */
export interface IssuesByNumberPage {
  issues: FetchedIssue[];
  hasNextPage: boolean;
  rateRemaining: number;
}

/** Which states a page fetches; a closed PR is closed or merged. */
export type PageStates = "open" | "closed" | "all";

export interface PageOptions {
  since: string | null;
  states: PageStates;
}

export interface RelationsPage {
  relations: Relations[];
  hasNextPage: boolean;
  rateRemaining: number | null;
}

export interface PullStatusPage {
  statuses: PullStatus[];
  hasNextPage: boolean;
  rateRemaining: number | null;
}

/** A branch to read failed jobs of; `suites` also reads its head commit's check suites. */
export interface CiBranch {
  name: string;
  suites: boolean;
}

export interface CiBranchesPage {
  branches: CiBranch[];
  hasNextPage: boolean;
  rateRemaining: number | null;
}

export interface CiJobsPage {
  jobs: CiJob[];
  /** Branches an unexpected error hit, whose cached jobs still hold. */
  failed: string[];
  hasNextPage: boolean;
  rateRemaining: number | null;
}

/**
 * The code host the sync reads issues, PRs, labels and CI jobs from. A paged read fetches a page
 * when the caller asks for the next one, so a caller that stops early costs no further request.
 */
export interface Forge {
  issues(repo: string, options: PageOptions): AsyncIterable<IssuesPage>;
  /** Same contract as `issues`; with `since`, paging ends at the first older PR. */
  pulls(repo: string, options: PageOptions): AsyncIterable<IssuesPage>;
  /** The issues with these numbers, paged like `pullStatuses`; one the forge lacks is left out. */
  issuesByNumber(repo: string, numbers: number[]): AsyncIterable<IssuesByNumberPage>;
  /** The relations of every open issue. */
  relations(repo: string): AsyncIterable<RelationsPage>;
  /** Statuses of the PRs, in as many pages as the forge splits them into; none for no PRs. */
  pullStatuses(repo: string, numbers: number[]): AsyncIterable<PullStatusPage>;
  ciBranches(repo: string): AsyncIterable<CiBranchesPage>;
  /** Failed jobs on the branches, paged like `pullStatuses`. */
  ciJobs(repo: string, branches: CiBranch[]): AsyncIterable<CiJobsPage>;
  /** Login of the account the token belongs to. */
  viewer(): Promise<string>;
  repoLabels(repo: string): Promise<Omit<LabelDef, "repo">[]>;
}
