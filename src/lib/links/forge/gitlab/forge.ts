import type {
  CiBranch,
  Forge,
  IssuesByNumberPage,
  IssuesPage,
  PageOptions,
  RelationsPage,
} from "../../../pacts/forge";
import type { GitlabClient } from "./client";

import { batched } from "../batched";
import { paged } from "../page";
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

  async *issues(): AsyncGenerator<IssuesPage> {}

  pulls(repo: string, options: PageOptions) {
    return paged((after) => fetchMergeRequestsPage(this.gitlab, repo, { ...options, after }));
  }

  async *issuesByNumber(): AsyncGenerator<IssuesByNumberPage> {}

  async *relations(): AsyncGenerator<RelationsPage> {}

  pullStatuses(repo: string, numbers: number[]) {
    return batched(numbers, STATUS_BATCH, (batch) => fetchStatuses(this.gitlab, repo, batch));
  }

  ciBranches(repo: string) {
    return paged((after) => fetchCiBranchesPage(this.gitlab, repo, after));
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
