import { describe, expect, it } from "vitest";

import { fakeGitlab } from "../../../__fixtures__/gitlab";
import { GitlabForge } from "./forge";

describe("GitlabForge", () => {
  it("has no issues, and asks GitLab for none", async () => {
    const { gitlab, requests } = fakeGitlab();
    const forge = new GitlabForge(gitlab);

    await expect(Array.fromAsync(forge.issues())).resolves.toEqual([]);
    await expect(Array.fromAsync(forge.relations())).resolves.toEqual([]);

    expect(requests).toEqual([]);
  });

  it("asks for merge request statuses 50 at a time", async () => {
    const empty = { data: { project: { mergeRequests: { nodes: [] } } } };
    const { gitlab, requests } = fakeGitlab(empty, empty);
    const numbers = Array.from({ length: 51 }, (_, i) => i + 1);

    const pages = await Array.fromAsync(new GitlabForge(gitlab).pullStatuses("group/app", numbers));

    expect(pages.map((page) => page.hasNextPage)).toEqual([true, false]);
    expect(requests.map(({ variables }) => (variables.iids as string[]).length)).toEqual([50, 1]);
  });

  it("asks for the CI jobs of 5 branches at a time", async () => {
    const project = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [
        [`p${i}`, { nodes: [] }],
        [`m${i}`, { nodes: [] }],
      ]).flat(),
    );
    const { gitlab, requests } = fakeGitlab({ data: { project } }, { data: { project } });
    const branches = Array.from({ length: 6 }, (_, i) => ({ name: `b${i}`, suites: false }));

    await Array.fromAsync(new GitlabForge(gitlab).ciJobs("group/app", branches));

    // Each request also carries the project path.
    expect(requests.map(({ variables }) => Object.keys(variables).length - 1)).toEqual([5, 1]);
  });
});
