import type {
  RelationsPage,
  CiBranch,
  Forge,
  IssuesByNumberPage,
  IssuesPage,
  PageOptions,
} from "../../../pacts/forge";
import type { GitlabClient } from "./client";

import { batched } from "../batched";
import { fetchCiBranchesPage, fetchCiJobs } from "./ci";
import { fetchLabels, fetchMergeRequestsPage, fetchStatuses, fetchViewer } from "./merge-requests";

/**
 * Merge requests per status query and branches per CI job query, bounded by GitLab's GraphQL
 * query complexity.
 */
const STATUS_BATCH = 50;
const CI_BATCH = 5;

/** A self-managed GitLab: merge requests as PRs and failed pipeline jobs; no issues. */
export class GitlabForge implements Forge {
  constructor(private readonly gitlab: GitlabClient) {}

  async issuesPage(): Promise<IssuesPage> {
    return { issues: [], hasNextPage: false, endCursor: null, rateRemaining: null };
  }

  pullsPage(repo: string, options: PageOptions) {
    return fetchMergeRequestsPage(this.gitlab, repo, options);
  }

  async *issuesByNumber(): AsyncGenerator<IssuesByNumberPage> {}

  async relationsPage(): Promise<RelationsPage> {
    return { relations: [], hasNextPage: false, endCursor: null, rateRemaining: null };
  }

  pullStatuses(repo: string, numbers: number[]) {
    return batched(numbers, STATUS_BATCH, (batch) => fetchStatuses(this.gitlab, repo, batch));
  }

  ciBranchesPage(repo: string, after: string | null) {
    return fetchCiBranchesPage(this.gitlab, repo, after);
  }

  ciJobs(repo: string, branches: CiBranch[]) {
    return batched(branches, CI_BATCH, (batch) => fetchCiJobs(this.gitlab, repo, batch));
  }

  viewer() {
    return fetchViewer(this.gitlab);
  }

  repoLabels(repo: string) {
    return fetchLabels(this.gitlab, repo);
  }
}
