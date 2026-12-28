import type { CiBranch, Forge, PageOptions } from "../../../pacts/forge";
import type { GithubClient } from "./client";

import { batched } from "../batched";
import { paged } from "../page";
import { fetchCiBranchesPage, fetchCiJobs } from "./ci";
import {
  fetchIssuesByNumber,
  fetchIssuesPage,
  fetchPullsPage,
  fetchPullStatuses,
  fetchRelationsPage,
  fetchRepoLabels,
  fetchViewer,
} from "./issues";

/**
 * Issues per query by number, PRs per status query and branches per CI job query, bounded by
 * GitHub's GraphQL query cost.
 */
const ISSUE_BATCH = 50;
const STATUS_BATCH = 50;
const CI_BATCH = 20;

export class GithubForge implements Forge {
  constructor(private readonly gh: GithubClient) {}

  issues(repo: string, options: PageOptions) {
    return paged((after) => fetchIssuesPage(this.gh, repo, { ...options, after }));
  }

  pulls(repo: string, options: PageOptions) {
    return paged((after) => fetchPullsPage(this.gh, repo, { ...options, after }));
  }

  issuesByNumber(repo: string, numbers: number[]) {
    return batched(numbers, ISSUE_BATCH, (batch) => fetchIssuesByNumber(this.gh, repo, batch));
  }

  relations(repo: string) {
    return paged((after) => fetchRelationsPage(this.gh, repo, after));
  }

  pullStatuses(repo: string, numbers: number[]) {
    return batched(numbers, STATUS_BATCH, (batch) => fetchPullStatuses(this.gh, repo, batch));
  }

  ciBranches(repo: string) {
    return paged((after) => fetchCiBranchesPage(this.gh, repo, after));
  }

  ciJobs(repo: string, branches: CiBranch[]) {
    return batched(branches, CI_BATCH, (batch) => fetchCiJobs(this.gh, repo, batch));
  }

  viewer() {
    return fetchViewer(this.gh);
  }

  repoLabels(repo: string) {
    return fetchRepoLabels(this.gh, repo);
  }
}
