import { describe, expect, it } from "vitest";

import { fakeGitlab } from "../../../__fixtures__/gitlab";
import {
  type BranchMergeRequestNode,
  fetchCiBranchesPage,
  fetchCiJobs,
  type PipelineNode,
  toCiJobs,
} from "./ci";

const REPO = "group/app";

const job = (name: string, allowFailure = false) => ({
  name,
  webPath: `/${REPO}/-/jobs/${name}`,
  finishedAt: "2026-02-01T10:00:00Z",
  allowFailure,
});

const pipeline = (overrides: Partial<PipelineNode> = {}): PipelineNode => ({
  sha: "abc",
  path: `/${REPO}/-/pipelines/1`,
  createdAt: "2026-02-01T09:00:00Z",
  commit: { author: { username: "ann" } },
  user: { username: "ann" },
  jobs: { nodes: [job("rspec")] },
  ...overrides,
});

const mergeRequest = (overrides: Partial<BranchMergeRequestNode> = {}): BranchMergeRequestNode => ({
  iid: "12",
  webUrl: `https://git.example.com/${REPO}/-/merge_requests/12`,
  state: "opened",
  closedAt: null,
  diffHeadSha: "abc",
  author: { username: "bob" },
  assignees: { nodes: [] },
  sourceProjectId: 1,
  targetProjectId: 1,
  ...overrides,
});

const jobsOf = (node: PipelineNode, mergeRequests: BranchMergeRequestNode[] = []) =>
  toCiJobs(fakeGitlab().gitlab, REPO, "feature", node, mergeRequests);

describe("toCiJobs", () => {
  it("maps a failed job, with the open merge request and both authors", () => {
    expect(jobsOf(pipeline(), [mergeRequest()])).toEqual([
      {
        repo: REPO,
        branch: "feature",
        workflow: null,
        name: "rspec",
        url: "https://git.example.com/group/app/-/jobs/rspec",
        failedAt: "2026-02-01T10:00:00Z",
        authors: ["ann", "bob"],
        assignees: [],
        pr: {
          number: 12,
          url: "https://git.example.com/group/app/-/merge_requests/12",
          closedAt: null,
        },
      },
    ]);
  });

  it("adds the user who started the pipeline to the authors", () => {
    expect(jobsOf(pipeline({ user: { username: "cy" } }))[0]?.authors).toEqual(["ann", "cy"]);
  });

  it("gives the assignees of the open merge request as assignees, not as authors", () => {
    const assigned = mergeRequest({
      assignees: {
        nodes: [
          { username: "cy", avatarUrl: "/uploads/cy.png" },
          { username: "bob", avatarUrl: null },
        ],
      },
    });
    expect(jobsOf(pipeline(), [assigned])[0]).toMatchObject({
      authors: ["ann", "bob"],
      assignees: [
        { login: "cy", avatarUrl: "https://git.example.com/uploads/cy.png" },
        { login: "bob", avatarUrl: "" },
      ],
    });
    const closed = { ...assigned, state: "closed" as const };
    expect(jobsOf(pipeline(), [closed])[0]).toMatchObject({ authors: ["ann"], assignees: [] });
  });

  it("drops a job that is allowed to fail", () => {
    const node = pipeline({ jobs: { nodes: [job("lint", true), job("rspec")] } });
    expect(jobsOf(node).map((each) => each.name)).toEqual(["rspec"]);
  });

  it("gives none once a merged merge request has the commit as head", () => {
    expect(jobsOf(pipeline(), [mergeRequest({ state: "merged" })])).toEqual([]);
    expect(
      jobsOf(pipeline(), [mergeRequest({ state: "merged", diffHeadSha: "old" })]),
    ).toHaveLength(1);
  });

  it("ignores a merge request from a fork's branch of the same name", () => {
    for (const state of ["opened", "merged", "closed"] as const) {
      const fork = mergeRequest({ state, sourceProjectId: 2 });
      expect(jobsOf(pipeline(), [fork])).toMatchObject([
        { authors: ["ann"], assignees: [], pr: null },
      ]);
    }
  });

  it("takes the closed merge request whose head is the commit, without its author", () => {
    const closed = mergeRequest({ state: "closed", closedAt: "2026-02-02T00:00:00Z" });
    expect(jobsOf(pipeline(), [closed])[0]).toMatchObject({
      authors: ["ann"],
      pr: { number: 12, closedAt: "2026-02-02T00:00:00Z" },
    });
    expect(jobsOf(pipeline(), [{ ...closed, diffHeadSha: "old" }])[0]?.pr).toBeNull();
  });
});

describe("fetchCiBranchesPage", () => {
  it("lists the branches whose newest pipeline failed", async () => {
    const { gitlab, requests } = fakeGitlab({
      data: {
        project: {
          pipelines: {
            pageInfo: { hasNextPage: true, endCursor: "c2" },
            nodes: [{ ref: "main" }, { ref: "feature" }],
          },
        },
      },
    });
    await expect(fetchCiBranchesPage(gitlab, REPO, "c1")).resolves.toEqual({
      branches: [
        { name: "main", suites: false },
        { name: "feature", suites: false },
      ],
      hasNextPage: true,
      endCursor: "c2",
      rateRemaining: 480,
    });
    expect(requests[0]?.variables).toEqual({ path: REPO, after: "c1" });
    expect(requests[0]?.query).toContain("scope: BRANCHES, status: FAILED");
  });
});

describe("fetchCiJobs", () => {
  it("reads each branch's newest pipeline, and skips a branch without one", async () => {
    const { gitlab, requests } = fakeGitlab({
      data: {
        project: {
          p0: { nodes: [pipeline()] },
          m0: { nodes: [] },
          p1: { nodes: [] },
          m1: { nodes: [mergeRequest()] },
        },
      },
    });
    const branches = [
      { name: "main", suites: false },
      { name: "feature", suites: false },
    ];
    const page = await fetchCiJobs(gitlab, REPO, branches);
    expect(page.jobs.map(({ branch, name, pr }) => ({ branch, name, pr }))).toEqual([
      { branch: "main", name: "rspec", pr: null },
    ]);
    expect(page.failed).toEqual([]);
    expect(requests[0]?.variables).toEqual({ path: REPO, b0: "main", b1: "feature" });
    expect(requests[0]?.query).toContain("pipelines(ref: $b0, scope: BRANCHES, first: 1)");
    expect(requests[0]?.query).toContain("sourceProjectId targetProjectId");
    expect(requests[0]?.query).toContain("assignees(first: 10) { nodes { username avatarUrl } }");
  });

  it("names a project the token cannot read", async () => {
    const { gitlab } = fakeGitlab({ data: { project: null } });
    await expect(fetchCiJobs(gitlab, REPO, [{ name: "main", suites: false }])).rejects.toThrow(
      "project group/app not found or not accessible",
    );
  });
});
