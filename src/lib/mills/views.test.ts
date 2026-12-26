import { describe, expect, it } from "vitest";

import type { Issue } from "../pacts/issues";

import { DASHBOARD, makeIssue, REPO } from "../__fixtures__/issues";
import { ConfigSchema } from "../pacts/config";
import { NotFoundError } from "../pacts/services";
import { Views } from "./views";

function views(issues: Issue[] = [], hidden: string[] = []) {
  const config = ConfigSchema.parse({ repos: [REPO], dashboards: [DASHBOARD] });
  const store = { snapshot: () => ({ issues, jobs: [] }), listLabels: () => [] };
  const syncer = {
    status: () => ({
      version: 0,
      boot: "a",
      runs: 0,
      seq: 0,
      lastSyncAt: null,
      lastError: null,
      rateRemaining: null,
      inFlight: [],
      queued: [],
      repos: {},
      viewer: null,
    }),
  };
  return new Views({ config: () => config, store, syncer, viewer: async () => null }, hidden);
}

describe("Views", () => {
  it("builds a board with no viewer", async () => {
    const { dashboard, board } = await views().board(DASHBOARD.id, {});
    expect(dashboard.id).toBe(DASHBOARD.id);
    expect(board.total).toBe(0);
  });

  it("leaves out the repos switched off, and reports those in the config", async () => {
    const v = views([makeIssue({ number: 1 })], [REPO, "acme/gone"]);
    const { board } = await v.board(DASHBOARD.id, {});
    expect(board.hidden).toEqual([REPO]);
    expect(board.total).toBe(0);
  });

  it("hands the nav the repos switched off", async () => {
    const nav = await views([], [REPO]).nav();
    expect(nav.hidden).toEqual([REPO]);
  });

  it("finds no inbox under a board's id", async () => {
    await expect(views().inbox(DASHBOARD.id, {})).rejects.toThrow(NotFoundError);
  });
});
