import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cachedIssue, label, makeIssue, makeJob, REPO } from "../../__fixtures__/issues";
import { Db } from "./sqlite";

describe("Db migration", () => {
  it("adds the author column to a pre-existing database and forces a full resync", () => {
    const dir = mkdtempSync(join(tmpdir(), "landschaft-db-"));
    const file = join(dir, "old.db");
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE issues (repo TEXT NOT NULL, number INTEGER NOT NULL, node_id TEXT NOT NULL,
        title TEXT NOT NULL, state TEXT NOT NULL, url TEXT NOT NULL, issue_type TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT,
        labels_json TEXT NOT NULL DEFAULT '[]', assignees_json TEXT NOT NULL DEFAULT '[]',
        parent_repo TEXT, parent_number INTEGER, sub_total INTEGER NOT NULL DEFAULT 0,
        sub_completed INTEGER NOT NULL DEFAULT 0, sub_percent INTEGER NOT NULL DEFAULT 0,
        blocked_by_total INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (repo, number));
      CREATE TABLE sync_state (repo TEXT PRIMARY KEY, last_sync_at TEXT, last_full_sync_at TEXT,
        last_error TEXT, updated_at TEXT);
      INSERT INTO sync_state (repo, last_sync_at) VALUES ('acme/app', '2026-01-01T00:00:00Z');
    `);
    old.close();

    const db = new Db(file);
    expect(db.getSyncState("acme/app")).toMatchObject({ lastSyncAt: null, backend: "github" });
    db.upsertIssues([makeIssue({ number: 1, author: "ann", reviewers: ["cy"] })]);
    expect(cachedIssue(db, REPO, 1)).toMatchObject({ author: "ann", reviewers: ["cy"] });
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("adds the closed window column and keeps the sync state", () => {
    const dir = mkdtempSync(join(tmpdir(), "landschaft-db-"));
    const file = join(dir, "old.db");
    new Db(file).close();
    const raw = new DatabaseSync(file);
    raw.exec(`
      ALTER TABLE sync_state DROP COLUMN filled_closed_days;
      INSERT INTO sync_state (repo, last_sync_at) VALUES ('acme/app', '2026-01-01T00:00:00Z');
    `);
    raw.close();

    const db = new Db(file);
    expect(db.getSyncState("acme/app")).toMatchObject({
      lastSyncAt: "2026-01-01T00:00:00Z",
      filledClosedDays: null,
    });
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("adds the backend column and marks the synced repos as read from GitHub", () => {
    const dir = mkdtempSync(join(tmpdir(), "landschaft-db-"));
    const file = join(dir, "old.db");
    new Db(file).close();
    const raw = new DatabaseSync(file);
    raw.exec(`
      ALTER TABLE sync_state DROP COLUMN backend;
      INSERT INTO sync_state (repo, last_sync_at) VALUES ('acme/app', '2026-01-01T00:00:00Z');
    `);
    raw.close();

    const db = new Db(file);
    expect(db.getSyncState("acme/app")).toMatchObject({
      lastSyncAt: "2026-01-01T00:00:00Z",
      backend: "github",
    });
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("adds the assignees column to the cached CI jobs, which keep no assignees", () => {
    const dir = mkdtempSync(join(tmpdir(), "landschaft-db-"));
    const file = join(dir, "old.db");
    const first = new Db(file);
    first.setCiJobs(REPO, [makeJob({ name: "test" })]);
    first.close();
    const raw = new DatabaseSync(file);
    raw.exec("ALTER TABLE ci_jobs DROP COLUMN assignees_json");
    raw.close();

    const db = new Db(file);
    expect(db.listCiJobs([REPO])).toEqual([makeJob({ name: "test" })]);
    const assigned = makeJob({ name: "lint", assignees: [{ login: "cy", avatarUrl: "a.png" }] });
    db.setCiJobs(REPO, [assigned]);
    expect(db.listCiJobs([REPO])).toEqual([assigned]);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("drops cached statuses that are not PR status labels", () => {
    const dir = mkdtempSync(join(tmpdir(), "landschaft-db-"));
    const file = join(dir, "old.db");
    const first = new Db(file);
    first.upsertIssues([makeIssue({ number: 1, kind: "pr" })]);
    first.close();
    const raw = new DatabaseSync(file);
    raw.exec(`UPDATE issues SET status_json = '["is:ci-not-ok","has:pr","is:conflicting"]'`);
    raw.close();

    const db = new Db(file);
    expect(cachedIssue(db, REPO, 1)?.statuses).toEqual(["is:conflicting"]);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("Db", () => {
  let db: Db;

  beforeEach(() => {
    db = new Db(":memory:");
  });

  afterEach(() => {
    db.close();
  });

  it("upserts issues idempotently and updates changed fields", () => {
    const issue = makeIssue({
      number: 1,
      labels: [label("bug")],
      author: "ann",
      parent: { repo: REPO, number: 9, state: "CLOSED" },
    });
    db.upsertIssues([issue, issue]);
    expect(db.listIssues([REPO])).toEqual([issue]);

    db.upsertIssues([
      { ...issue, title: "Renamed", state: "CLOSED", closedAt: "2026-03-01T00:00:00Z" },
    ]);
    expect(cachedIssue(db, REPO, 1)).toMatchObject({ title: "Renamed", state: "CLOSED" });
    expect(db.listIssues([REPO])).toHaveLength(1);
  });

  it("rewrites blockers on every upsert", () => {
    const issue = makeIssue({
      number: 2,
      blockedBy: [
        { repo: REPO, number: 1, state: "OPEN" },
        { repo: "acme/lib", number: 7, state: "CLOSED" },
      ],
      blockedByTotal: 2,
    });
    db.upsertIssues([issue]);
    expect(cachedIssue(db, REPO, 2)?.blockedBy).toEqual(issue.blockedBy);

    db.upsertIssues([
      { ...issue, blockedBy: [{ repo: REPO, number: 1, state: "CLOSED" }], blockedByTotal: 1 },
    ]);
    expect(cachedIssue(db, REPO, 2)?.blockedBy).toEqual([
      { repo: REPO, number: 1, state: "CLOSED" },
    ]);
    expect(db.listIssues([REPO])[0]?.blockedBy).toEqual([
      { repo: REPO, number: 1, state: "CLOSED" },
    ]);
  });

  it("replaces the relations of a cached issue, and stores none for one it lacks", () => {
    const blocker = { repo: "acme/lib", number: 7, state: "OPEN" as const };
    db.upsertIssues([makeIssue({ number: 2, blockedBy: [blocker], blockedByTotal: 1 })]);
    const parent = { repo: REPO, number: 1, state: "OPEN" as const };

    const subIssues = { total: 4, completed: 1, percent: 25 };

    db.setRelations(REPO, [
      { number: 2, parent, subIssues, blockedBy: [], blockedByTotal: 0 },
      { number: 3, parent: null, subIssues, blockedBy: [blocker], blockedByTotal: 1 },
    ]);

    expect(cachedIssue(db, REPO, 2)).toMatchObject({
      parent,
      subIssues,
      blockedBy: [],
      blockedByTotal: 0,
    });
    db.upsertIssues([makeIssue({ number: 3 })]);
    expect(cachedIssue(db, REPO, 3)?.blockedBy).toEqual([]);
  });

  it("lists only the requested repos", () => {
    db.upsertIssues([makeIssue({ number: 1 }), makeIssue({ number: 1, repo: "acme/lib" })]);
    expect(db.listIssues(["acme/lib"]).map((i) => i.repo)).toEqual(["acme/lib"]);
    expect(db.listIssues([REPO, "acme/lib"])).toHaveLength(2);
    expect(db.listIssues([])).toEqual([]);
  });

  it("closes open issues a full sync did not see", () => {
    db.upsertIssues([
      makeIssue({ number: 1 }),
      makeIssue({ number: 2 }),
      makeIssue({ number: 3, state: "CLOSED" }),
      makeIssue({ number: 1, repo: "acme/lib" }),
    ]);
    expect(db.closeMissing(REPO, new Set([2]))).toBe(1);
    expect(cachedIssue(db, REPO, 1)?.state).toBe("CLOSED");
    expect(cachedIssue(db, REPO, 2)?.state).toBe("OPEN");
    expect(cachedIssue(db, "acme/lib", 1)?.state).toBe("OPEN");
    expect(db.closeMissing(REPO, new Set([2]))).toBe(0);
  });

  it("replaces the label catalogue per repo", () => {
    db.upsertLabels(REPO, [{ name: "bug", color: "ff0000", description: null }]);
    db.upsertLabels("acme/lib", [{ name: "docs", color: "00ff00", description: "Docs" }]);
    db.upsertLabels(REPO, [{ name: "feature", color: "0000ff", description: null }]);
    expect(db.listLabels([REPO, "acme/lib"])).toEqual([
      { repo: "acme/lib", name: "docs", color: "00ff00", description: "Docs" },
      { repo: REPO, name: "feature", color: "0000ff", description: null },
    ]);
  });

  it("clears everything cached for one repo and records its new backend", () => {
    const dir = mkdtempSync(join(tmpdir(), "landschaft-db-"));
    const file = join(dir, "clear.db");
    const stored = new Db(file);
    for (const repo of [REPO, "acme/lib"]) {
      const blockedBy = [{ repo, number: 2, state: "OPEN" as const }];
      stored.upsertIssues([makeIssue({ number: 1, repo, blockedBy })]);
      stored.upsertLabels(repo, [{ name: "bug", color: "ff0000", description: null }]);
      stored.setCiJobs(repo, [makeJob({ name: "test", repo })]);
      stored.setSyncState(repo, { backend: "github", lastSyncAt: "2026-01-01T00:00:00Z" });
    }

    stored.clearRepo(REPO, "gitlab");

    // Every table, so a new per-repo one fails here until this test fills it and the clear covers it.
    const raw = new DatabaseSync(file);
    const tables = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'sync_state'")
      .all() as unknown as { name: string }[];
    for (const { name } of tables) {
      const repos = raw.prepare(`SELECT DISTINCT repo FROM ${name}`).all();
      expect([name, repos.map(({ repo }) => repo)]).toEqual([name, ["acme/lib"]]);
    }
    expect(stored.getSyncState(REPO)).toMatchObject({ backend: "gitlab", lastSyncAt: null });
    expect(stored.getSyncState("acme/lib")?.lastSyncAt).toBe("2026-01-01T00:00:00Z");
    raw.close();
    stored.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("stores sync state as a patch", () => {
    expect(db.getSyncState(REPO)).toBeNull();
    db.setSyncState(REPO, {
      lastSyncAt: "2026-01-01T00:00:00Z",
      lastFullSyncAt: "2026-01-01T00:00:00Z",
      filledClosedDays: 7,
      backend: "gitlab",
    });
    db.setSyncState(REPO, { lastError: "boom" });
    expect(db.getSyncState(REPO)).toEqual({
      repo: REPO,
      backend: "gitlab",
      lastSyncAt: "2026-01-01T00:00:00Z",
      lastFullSyncAt: "2026-01-01T00:00:00Z",
      filledClosedDays: 7,
      lastError: "boom",
      lastAttemptAt: null,
    });
  });
});
