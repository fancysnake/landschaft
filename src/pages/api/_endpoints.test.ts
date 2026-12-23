import type { APIContext, APIRoute } from "astro";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Services } from "../../lib/pacts/services";

import { DASHBOARD, makeIssue, REPO } from "../../lib/__fixtures__/issues";
import { Db } from "../../lib/links/db/sqlite";
import { GithubForge } from "../../lib/links/forge/github/forge";
import { ConfigKeeper } from "../../lib/mills/config";
import { Syncer } from "../../lib/mills/sync";
import { Views } from "../../lib/mills/views";
import { type Config, ConfigSchema } from "../../lib/pacts/config";
import { HIDDEN_REPOS_COOKIE } from "../../lib/pacts/web";
import { onRequest } from "../../middleware";
import { GET as board } from "./dashboards/[id]/board";
import { POST as sync } from "./sync";

let db: Db;
let services: (hidden: string[]) => Services;

vi.mock("../../lib/inits", () => ({ getApp: () => ({ services }) }));

beforeEach(() => {
  db = new Db(":memory:");
  let stored = ConfigSchema.parse({ repos: [REPO], dashboards: [DASHBOARD] });
  const store = {
    load: () => stored,
    save: (raw: unknown): Config => (stored = ConfigSchema.parse(raw)),
  };
  const offline = {
    gql: async () => {
      throw new Error("offline");
    },
  };
  const forge = new GithubForge(offline);
  const syncer = new Syncer({
    db,
    forges: { github: forge, gitlab: forge },
    config: store.load,
  });
  const config = new ConfigKeeper(store, syncer);
  const viewDeps = { config: store.load, store: db, syncer, viewer: async () => null };
  services = (hidden) => ({ config, sync: syncer, views: new Views(viewDeps, hidden) });
});

afterEach(async () => {
  await services([]).sync.syncAll([]);
  db.close();
});

/** Calls `endpoint` behind the middleware, the way Astro does for `path`, with `body` as JSON when given. */
async function call(
  endpoint: APIRoute,
  path: string,
  {
    body,
    params = {},
    cookies = {},
  }: { body?: unknown; params?: Record<string, string>; cookies?: Record<string, string> } = {},
) {
  const url = new URL(path, "http://localhost");
  const request = new Request(url, {
    method: body === undefined ? "GET" : "POST",
    body: typeof body === "string" ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const jar = { get: (name: string) => (name in cookies ? { value: cookies[name] } : undefined) };
  const context = {
    cookies: jar,
    locals: {},
    params,
    request,
    url,
  } as unknown as APIContext;
  const response = (await onRequest(context, async () => endpoint(context))) as Response;
  return { status: response.status, body: await response.json() };
}

describe("POST /api/sync", () => {
  it("starts a sync-all over every configured repo", async () => {
    const response = await call(sync, "/api/sync", { body: {} });
    expect(response).toMatchObject({ status: 202, body: { run: 1, status: { runs: 0 } } });
    await vi.waitFor(() =>
      expect(services([]).sync.status()).toMatchObject({ runs: 1, lastError: `${REPO}: offline` }),
    );
  });

  it("answers 400 for a repo outside the config", async () => {
    expect(await call(sync, "/api/sync", { body: { repos: ["acme/other"] } })).toEqual({
      status: 400,
      body: { error: "not configured: acme/other" },
    });
  });

  it("answers 400 for the repo key", async () => {
    const response = await call(sync, "/api/sync", { body: { repo: REPO } });
    expect(response).toMatchObject({ status: 400, body: { error: "validation failed" } });
  });

  it("answers 400 for a body that is not JSON", async () => {
    expect(await call(sync, "/api/sync", { body: "{" })).toEqual({
      status: 400,
      body: { error: "invalid JSON body" },
    });
  });
});

describe("GET /api/dashboards/[id]/board", () => {
  it("returns the board", async () => {
    const response = await call(board, "/api/dashboards/main/board", { params: { id: "main" } });
    expect(response).toMatchObject({ status: 200, body: { dashboard: { id: "main" } } });
  });

  it("leaves out the repos the cookie switches off", async () => {
    db.upsertIssues([makeIssue({ number: 1 })]);
    const params = { id: "main" };
    expect(await call(board, "/api/dashboards/main/board", { params })).toMatchObject({
      body: { board: { hidden: [] } },
    });
    const cookies = { [HIDDEN_REPOS_COOKIE]: `acme/other,${REPO}` };
    expect(await call(board, "/api/dashboards/main/board", { params, cookies })).toMatchObject({
      body: { board: { hidden: [REPO], total: 0 } },
    });
  });

  it("answers 404 for an unknown dashboard", async () => {
    expect(await call(board, "/api/dashboards/nope/board", { params: { id: "nope" } })).toEqual({
      status: 404,
      body: { error: "board not found" },
    });
  });
});
