import type { CiBranch, CiBranchesPage, CiJobsPage } from "../../../pacts/forge";
import type { CiJob } from "../../../pacts/issues";
import type { Cursored, PageInfo } from "../page";
import type { GitlabClient } from "./client";

import {
  ASSIGNEES,
  type AssigneeNode,
  found,
  type State,
  toAssignee,
  type User,
} from "./merge-requests";

/**
 * `scope: BRANCHES` keeps the newest pipeline of each branch that still exists.
 * shortcut: a merged-results or merge-train pipeline runs on a `refs/merge-requests/…` ref, so
 * its failed jobs get no cards; read each open merge request's head pipeline if that bites.
 */
const CI_BRANCHES_QUERY = `
query CiBranches($path: ID!, $after: String) {
  project(fullPath: $path) {
    pipelines(scope: BRANCHES, status: FAILED, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ref }
    }
  }
}`;

/** Branches whose newest pipeline failed, scheduled and manually run pipelines included. */
export async function fetchCiBranchesPage(
  gitlab: GitlabClient,
  repo: string,
  after: string | null,
): Promise<Cursored<CiBranchesPage>> {
  const { data, rateRemaining } = await gitlab.gql<{
    project: { pipelines: { pageInfo: PageInfo; nodes: { ref: string | null }[] } } | null;
  }>(CI_BRANCHES_QUERY, { path: repo, after });
  const { pageInfo, nodes } = found(repo, data.project).pipelines;
  return {
    branches: nodes.flatMap(({ ref }) => (ref === null ? [] : [{ name: ref, suites: false }])),
    hasNextPage: pageInfo.hasNextPage,
    endCursor: pageInfo.endCursor,
    rateRemaining,
  };
}

export interface PipelineNode {
  sha: string | null;
  path: string | null;
  createdAt: string;
  commit: { author: User | null } | null;
  /** Who started the pipeline: the pusher, the one who ran it by hand, or the schedule's owner. */
  user: User | null;
  jobs: {
    nodes: {
      name: string | null;
      webPath: string | null;
      finishedAt: string | null;
      allowFailure: boolean;
    }[];
  };
}

/** A merge request from a branch, newest first in a response. */
export interface BranchMergeRequestNode {
  iid: string;
  webUrl: string | null;
  state: State;
  closedAt: string | null;
  diffHeadSha: string | null;
  author: User | null;
  assignees: { nodes: AssigneeNode[] };
  /** Differs from `targetProjectId` for a fork; null once the fork is deleted. */
  sourceProjectId: number | null;
  targetProjectId: number;
}

/**
 * The failed jobs of `branch`'s newest `pipeline`, none once a merged merge request has its
 * commit as head. A job allowed to fail is no failure. `authors` are the commit's author, the
 * user who started the pipeline and the author of the open merge request; `assignees` are those
 * of the open merge request. A fork's merge request is ignored: its source branch shares only the
 * name.
 */
export function toCiJobs(
  gitlab: GitlabClient,
  repo: string,
  branch: string,
  pipeline: PipelineNode,
  mergeRequests: BranchMergeRequestNode[],
): CiJob[] {
  const atHead = (mr: BranchMergeRequestNode) => mr.diffHeadSha === pipeline.sha;
  const own = mergeRequests.filter((mr) => mr.sourceProjectId === mr.targetProjectId);
  if (own.some((mr) => mr.state === "merged" && atHead(mr))) return [];
  const open = own.find((mr) => mr.state === "opened" || mr.state === "locked");
  // Without an open merge request, the newest closed one whose head is this commit ran the jobs.
  const mr = open ?? own.find((each) => each.state === "closed" && atHead(each));
  const authors = [pipeline.commit?.author, pipeline.user, open?.author].flatMap((user) =>
    user ? [user.username] : [],
  );
  const assignees = open?.assignees.nodes.map((user) => toAssignee(gitlab, user)) ?? [];
  const pr = mr && {
    number: Number(mr.iid),
    url: mr.webUrl ?? gitlab.absolute(`${repo}/-/merge_requests/${mr.iid}`),
    closedAt: open ? null : (mr.closedAt ?? pipeline.createdAt),
  };
  return pipeline.jobs.nodes.flatMap((job) =>
    job.allowFailure || job.name === null
      ? []
      : [
          {
            repo,
            branch,
            workflow: null,
            name: job.name,
            url: gitlab.absolute(job.webPath ?? pipeline.path ?? repo),
            failedAt: job.finishedAt ?? pipeline.createdAt,
            authors: [...new Set(authors)],
            assignees,
            pr: pr ?? null,
          },
        ],
  );
}

/**
 * Branch `index`'s newest pipeline with its failed jobs, and the merge requests from the branch,
 * as aliased fields.
 * shortcut: the first 100 failed jobs and the newest 10 merge requests per branch name, forks'
 * included; a failed child pipeline shows as its trigger job at most.
 */
const ciBranchFields = (index: number) => `
  p${index}: pipelines(ref: $b${index}, scope: BRANCHES, first: 1) { nodes {
    sha path createdAt
    commit { author { username } }
    user { username }
    jobs(statuses: [FAILED], retried: false, first: 100) {
      nodes { name webPath finishedAt allowFailure }
    }
  } }
  m${index}: mergeRequests(sourceBranches: [$b${index}], sort: CREATED_DESC, first: 10) {
    nodes { iid webUrl state closedAt diffHeadSha sourceProjectId targetProjectId author { username } ${ASSIGNEES} }
  }`;

type CiJobsProject = Record<`p${number}`, { nodes: PipelineNode[] }> &
  Record<`m${number}`, { nodes: BranchMergeRequestNode[] }>;

/**
 * The failed jobs on the branches, in one query; the caller bounds how many. An error fails the
 * whole query, so no branch is ever `failed` alone.
 */
export async function fetchCiJobs(
  gitlab: GitlabClient,
  repo: string,
  branches: CiBranch[],
): Promise<Omit<CiJobsPage, "hasNextPage">> {
  const params = branches.map((_, i) => `$b${i}: String!`).join(", ");
  const { data, rateRemaining } = await gitlab.gql<{ project: CiJobsProject | null }>(
    `query CiJobs($path: ID!, ${params}) {
      project(fullPath: $path) { ${branches.map((_, i) => ciBranchFields(i)).join("\n")} }
    }`,
    { path: repo, ...Object.fromEntries(branches.map(({ name }, i) => [`b${i}`, name])) },
  );
  const project = found(repo, data.project);
  const jobs = branches.flatMap(({ name }, i) => {
    const [pipeline] = project[`p${i}`].nodes;
    return pipeline ? toCiJobs(gitlab, repo, name, pipeline, project[`m${i}`].nodes) : [];
  });
  return { jobs, failed: [], rateRemaining };
}
