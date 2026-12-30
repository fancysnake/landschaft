import type {
  IssuesByNumberPage,
  IssuesPage,
  PageOptions,
  PullStatusPage,
  RelationsPage,
} from "../../../pacts/forge";
import type {
  FetchedIssue,
  IssueState,
  LabelDef,
  PullStatus,
  Relations,
} from "../../../pacts/issues";
import type { Cursored, PageInfo } from "../page";

import { PULL_STATUS_NAMES, type PullStatusLabel } from "../../../pacts/status";
import {
  type GithubClient,
  GithubError,
  isRed,
  type Login,
  splitRepo,
  type StatusState,
} from "./client";

const RELATION_FIELDS = `
  number
  parent { number state repository { nameWithOwner } }
  subIssuesSummary { total completed percentCompleted }
  issueDependenciesSummary { totalBlockedBy }
  # 50 is GitHub's cap per relationship type; isBlocked's blockedByTotal guard covers any it omits
  blockedBy(first: 50) { nodes { number state repository { nameWithOwner } } }`;

const ISSUE_FIELDS = `
fragment IssueFields on Issue {
  id title state url createdAt updatedAt closedAt
  issueType { name }
  author { login }
  labels(first: 50) { nodes { name color } }
  assignees(first: 10) { nodes { login avatarUrl } }
  ${RELATION_FIELDS}
}`;

const RELATIONS_PAGE_QUERY = `
query RelationsPage($owner: String!, $name: String!, $after: String) {
  rateLimit { remaining }
  repository(owner: $owner, name: $name) {
    issues(first: 100, after: $after, states: OPEN) {
      pageInfo { hasNextPage endCursor }
      nodes { ${RELATION_FIELDS} }
    }
  }
}`;

const ISSUES_PAGE_QUERY = `
query IssuesPage($owner: String!, $name: String!, $since: DateTime, $states: [IssueState!], $after: String) {
  rateLimit { remaining }
  repository(owner: $owner, name: $name) {
    issues(first: 50, after: $after, filterBy: { since: $since, states: $states },
           orderBy: { field: UPDATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ...IssueFields }
    }
  }
}
${ISSUE_FIELDS}`;

const PULL_FIELDS = `
fragment PullFields on PullRequest {
  id number title state url createdAt updatedAt closedAt
  author { login }
  labels(first: 50) { nodes { name color } }
  assignees(first: 10) { nodes { login avatarUrl } }
  closingIssuesReferences(first: 20) { nodes { number repository { nameWithOwner } } }
  reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } } } }
  latestReviews(first: 20) { nodes { author { login } } }
}`;

/** No `since` filter on pullRequests: newest first, the caller stops paging past `since`. */
const PULLS_PAGE_QUERY = `
query PullsPage($owner: String!, $name: String!, $states: [PullRequestState!], $after: String) {
  rateLimit { remaining }
  repository(owner: $owner, name: $name) {
    pullRequests(first: 50, after: $after, states: $states,
                 orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ...PullFields }
    }
  }
}
${PULL_FIELDS}`;

const VIEWER_QUERY = `query Viewer { viewer { login } }`;

const LABELS_QUERY = `
query Labels($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    labels(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { name color description }
    }
  }
}`;

export interface RelationsNode {
  number: number;
  parent: { number: number; state: IssueState; repository: { nameWithOwner: string } } | null;
  subIssuesSummary: { total: number; completed: number; percentCompleted: number };
  issueDependenciesSummary: { totalBlockedBy: number };
  blockedBy: {
    nodes: { number: number; state: IssueState; repository: { nameWithOwner: string } }[];
  };
}

export interface IssueNode extends RelationsNode {
  id: string;
  title: string;
  state: IssueState;
  url: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  issueType: { name: string } | null;
  author: { login: string } | null;
  labels: { nodes: { name: string; color: string }[] };
  assignees: { nodes: { login: string; avatarUrl: string }[] };
}

export interface PullNode {
  id: string;
  number: number;
  title: string;
  state: IssueState | "MERGED";
  url: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  author: { login: string } | null;
  labels: { nodes: { name: string; color: string }[] };
  assignees: { nodes: { login: string; avatarUrl: string }[] };
  closingIssuesReferences: {
    nodes: { number: number; repository: { nameWithOwner: string } }[];
  };
  /** A team asked to review has no login. */
  reviewRequests: { nodes: { requestedReviewer: Partial<Login> | null }[] };
  latestReviews: { nodes: { author: Login | null }[] };
}

interface IssuesPageData {
  rateLimit: { remaining: number };
  repository: { issues: { pageInfo: PageInfo; nodes: IssueNode[] } } | null;
}

interface RelationsPageData {
  rateLimit: { remaining: number };
  repository: { issues: { pageInfo: PageInfo; nodes: RelationsNode[] } } | null;
}

interface PullsPageData {
  rateLimit: { remaining: number };
  repository: { pullRequests: { pageInfo: PageInfo; nodes: PullNode[] } } | null;
}

interface LabelsData {
  repository: {
    labels: {
      pageInfo: PageInfo;
      nodes: { name: string; color: string; description: string | null }[];
    };
  } | null;
}

/** The fields issues and pull requests map the same way. */
function baseFields(repo: string, node: IssueNode | PullNode) {
  return {
    repo,
    number: node.number,
    nodeId: node.id,
    title: node.title,
    url: node.url,
    author: node.author?.login ?? null,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    closedAt: node.closedAt,
    labels: node.labels.nodes.map((l) => ({ name: l.name, color: l.color })),
    assignees: node.assignees.nodes.map((a) => ({ login: a.login, avatarUrl: a.avatarUrl })),
  };
}

export function toRelations(node: RelationsNode): Relations {
  return {
    number: node.number,
    parent: node.parent
      ? {
          repo: node.parent.repository.nameWithOwner,
          number: node.parent.number,
          state: node.parent.state,
        }
      : null,
    subIssues: {
      total: node.subIssuesSummary.total,
      completed: node.subIssuesSummary.completed,
      percent: node.subIssuesSummary.percentCompleted,
    },
    blockedBy: node.blockedBy.nodes.map((b) => ({
      repo: b.repository.nameWithOwner,
      number: b.number,
      state: b.state,
    })),
    blockedByTotal: node.issueDependenciesSummary.totalBlockedBy,
  };
}

export function toIssue(repo: string, node: IssueNode): FetchedIssue {
  return {
    ...baseFields(repo, node),
    ...toRelations(node),
    kind: "issue",
    state: node.state,
    issueType: node.issueType?.name ?? null,
    linked: [],
    reviewers: [],
  };
}

/** A merged PR counts as closed; its reviewers are those asked to review and those who did. */
export function toPull(repo: string, node: PullNode): FetchedIssue {
  const reviewers = [
    ...node.reviewRequests.nodes.map((request) => request.requestedReviewer?.login),
    ...node.latestReviews.nodes.map((review) => review.author?.login),
  ].filter((login) => login !== undefined);
  return {
    ...baseFields(repo, node),
    kind: "pr",
    state: node.state === "OPEN" ? "OPEN" : "CLOSED",
    issueType: null,
    parent: null,
    subIssues: { total: 0, completed: 0, percent: 0 },
    blockedBy: [],
    blockedByTotal: 0,
    linked: node.closingIssuesReferences.nodes.map((ref) => ({
      repo: ref.repository.nameWithOwner,
      number: ref.number,
    })),
    reviewers: [...new Set(reviewers)],
  };
}

const ISSUE_STATES = { open: ["OPEN"], closed: ["CLOSED"], all: null } as const;
const PULL_STATES = { open: ["OPEN"], closed: ["CLOSED", "MERGED"], all: null } as const;

export async function fetchIssuesPage(
  gh: GithubClient,
  repo: string,
  options: PageOptions,
  after: string | null,
): Promise<Cursored<IssuesPage>> {
  const data = await gh.gql<IssuesPageData>(ISSUES_PAGE_QUERY, {
    ...splitRepo(repo),
    since: options.since,
    states: ISSUE_STATES[options.states],
    after,
  });
  if (!data.repository) throw new GithubError(`repository ${repo} not found or not accessible`);
  const { issues } = data.repository;
  return {
    issues: issues.nodes.map((node) => toIssue(repo, node)),
    hasNextPage: issues.pageInfo.hasNextPage,
    endCursor: issues.pageInfo.endCursor,
    rateRemaining: data.rateLimit.remaining,
  };
}

/** The relations of a page of the open issues, 100 issues a query. */
export async function fetchRelationsPage(
  gh: GithubClient,
  repo: string,
  after: string | null,
): Promise<Cursored<RelationsPage>> {
  const data = await gh.gql<RelationsPageData>(RELATIONS_PAGE_QUERY, { ...splitRepo(repo), after });
  if (!data.repository) throw new GithubError(`repository ${repo} not found or not accessible`);
  const { issues } = data.repository;
  return {
    relations: issues.nodes.map(toRelations),
    hasNextPage: issues.pageInfo.hasNextPage,
    endCursor: issues.pageInfo.endCursor,
    rateRemaining: data.rateLimit.remaining,
  };
}

/**
 * The issues with these numbers, in one query of an aliased field each; the caller bounds how
 * many. One GitHub does not find is left out.
 */
export async function fetchIssuesByNumber(
  gh: GithubClient,
  repo: string,
  numbers: number[],
): Promise<Omit<IssuesByNumberPage, "hasNextPage">> {
  const data = await gh.gql<{
    rateLimit: { remaining: number };
    repository: Record<string, IssueNode | null> | null;
  }>(
    `query IssuesByNumber($owner: String!, $name: String!) {
      rateLimit { remaining }
      repository(owner: $owner, name: $name) {
        ${numbers.map((number) => `i${number}: issue(number: ${number}) { ...IssueFields }`).join("\n")}
      }
    }
    ${ISSUE_FIELDS}`,
    splitRepo(repo),
    { acceptError: (error) => error.type === "NOT_FOUND" },
  );
  if (!data.repository) throw new GithubError(`repository ${repo} not found or not accessible`);
  const nodes = Object.values(data.repository).filter((node) => node !== null);
  return {
    issues: nodes.map((node) => toIssue(repo, node)),
    rateRemaining: data.rateLimit.remaining,
  };
}

/** Same contract as fetchIssuesPage; with `since`, paging ends at the first older PR. */
export async function fetchPullsPage(
  gh: GithubClient,
  repo: string,
  options: PageOptions,
  after: string | null,
): Promise<Cursored<IssuesPage>> {
  const data = await gh.gql<PullsPageData>(PULLS_PAGE_QUERY, {
    ...splitRepo(repo),
    states: PULL_STATES[options.states],
    after,
  });
  if (!data.repository) throw new GithubError(`repository ${repo} not found or not accessible`);
  const { pageInfo, nodes } = data.repository.pullRequests;
  const since = options.since ? Date.parse(options.since) : null;
  const fresh =
    since === null ? nodes : nodes.filter((node) => Date.parse(node.updatedAt) >= since);
  return {
    issues: fresh.map((node) => toPull(repo, node)),
    hasNextPage: pageInfo.hasNextPage && fresh.length === nodes.length,
    endCursor: pageInfo.endCursor,
    rateRemaining: data.rateLimit.remaining,
  };
}

/** A commit status rollup entry: a check run, or a commit status. */
export type CheckContext =
  | { type: "CheckRun"; status: string }
  | { type: "StatusContext"; state: string };

function isRunning(check: CheckContext): boolean {
  return check.type === "StatusContext"
    ? check.state === "PENDING" || check.state === "EXPECTED"
    : check.status !== "COMPLETED";
}

export interface PullStatusNode {
  number: number;
  isDraft: boolean;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  author: Login | null;
  assignees: { nodes: { login: string }[] };
  commits: {
    nodes: {
      commit: {
        statusCheckRollup: { state: StatusState; contexts: { nodes: CheckContext[] } } | null;
      };
    }[];
  };
  reviewThreads: {
    nodes: { isResolved: boolean; comments: { nodes: { author: Login | null }[] } }[];
  };
}

/**
 * Unanswered: an unresolved review thread whose last comment is neither the PR author's nor an
 * assignee's.
 */
export function toPullStatus(node: PullStatusNode): PullStatus {
  const owners = new Set([node.author?.login, ...node.assignees.nodes.map((user) => user.login)]);
  owners.delete(undefined);
  const rollup = node.commits.nodes[0]?.commit.statusCheckRollup;
  const holds: Record<PullStatusLabel, boolean> = {
    "is:conflicting": node.mergeable === "CONFLICTING",
    // The commit's red X; it stays red while other checks still run.
    "is:ci:failed": isRed(rollup?.state),
    "is:ci:running": rollup?.contexts.nodes.some(isRunning) ?? false,
    "is:unanswered": node.reviewThreads.nodes.some(
      (thread) => !thread.isResolved && !owners.has(thread.comments.nodes[0]?.author?.login),
    ),
    "is:draft": node.isDraft,
    "is:approved": node.reviewDecision === "APPROVED",
    "is:changes-requested": node.reviewDecision === "CHANGES_REQUESTED",
  };
  return { number: node.number, statuses: PULL_STATUS_NAMES.filter((name) => holds[name]) };
}

/** Each PR is its own aliased field. ponytail: first 100 checks and review threads. */
function pullStatusField(number: number): string {
  return `pr${number}: pullRequest(number: ${number}) {
    number isDraft mergeable reviewDecision author { login } assignees(first: 10) { nodes { login } }
    commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { nodes {
      type: __typename
      ... on CheckRun { status }
      ... on StatusContext { state }
    } } } } } }
    reviewThreads(first: 100) { nodes { isResolved comments(last: 1) { nodes { author { login } } } } }
  }`;
}

/**
 * Merge conflicts, checks, the review decision and review threads of the PRs, in one query; the
 * caller bounds how many. Not all of it bumps a PR's `updatedAt`, so the sync asks for every open PR each time.
 */
export async function fetchPullStatuses(
  gh: GithubClient,
  repo: string,
  numbers: number[],
): Promise<Omit<PullStatusPage, "hasNextPage">> {
  const data = await gh.gql<{
    rateLimit: { remaining: number };
    repository: Record<string, PullStatusNode | null> | null;
  }>(
    `query PullStatus($owner: String!, $name: String!) {
      rateLimit { remaining }
      repository(owner: $owner, name: $name) { ${numbers.map(pullStatusField).join("\n")} }
    }`,
    splitRepo(repo),
  );
  if (!data.repository) throw new GithubError(`repository ${repo} not found or not accessible`);
  const nodes = Object.values(data.repository).filter((node) => node !== null);
  return { statuses: nodes.map(toPullStatus), rateRemaining: data.rateLimit.remaining };
}

/** Login of the account the token belongs to. */
export async function fetchViewer(gh: GithubClient): Promise<string> {
  const data = await gh.gql<{ viewer: { login: string } }>(VIEWER_QUERY, {});
  return data.viewer.login;
}

export async function fetchRepoLabels(
  gh: GithubClient,
  repo: string,
): Promise<Omit<LabelDef, "repo">[]> {
  const labels: Omit<LabelDef, "repo">[] = [];
  let after: string | null = null;
  do {
    const data: LabelsData = await gh.gql<LabelsData>(LABELS_QUERY, { ...splitRepo(repo), after });
    if (!data.repository) throw new GithubError(`repository ${repo} not found or not accessible`);
    const page = data.repository.labels;
    labels.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return labels;
}
