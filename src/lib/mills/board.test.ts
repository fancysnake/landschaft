import { describe, expect, it } from "vitest";

import type { InboxDashboard } from "../pacts/config";
import type { Filters } from "../pacts/views";

import {
  DASHBOARD,
  EVERYONE,
  label,
  makeIssue,
  makeJob,
  makeColumn,
  makeLane,
  REPO,
  snapshot,
} from "../__fixtures__/issues";
import { askedLabels, type FilterNode } from "../pacts/filter";
import { type Issue } from "../pacts/issues";
import { type Card, cellKey, laneRows } from "../pacts/views";
import {
  buildBoard,
  buildInbox,
  compile,
  isBlocked,
  placeIn,
  scopedRepos,
  unmatchedItems,
} from "./board";

/** An issue card's number, a CI job card's key. */
const numberOf = (card: Card) => (card.kind === "ci-job" ? card.name : card.number);
const asIssue = (card: Card | undefined) => (card?.kind === "ci-job" ? undefined : card);

const cell = (laneId: string, colId: string) => cellKey(laneId, colId);
const numbers = (board: ReturnType<typeof buildBoard>) =>
  board.cells[cell("rest", "todo")]?.map(numberOf);
/** `numbers` of a `DASHBOARD` board over `issues` under `query`. */
const shown = (issues: Issue[], query: Filters, hidden: string[] = []) =>
  numbers(buildBoard(snapshot(issues), DASHBOARD, { ...EVERYONE, query, hidden }));

/** A filter hits when it asks for one of the labels `hits`. */
const hitting =
  (...hits: string[]) =>
  (node: FilterNode) =>
    askedLabels(node).some((name) => hits.includes(name));

const ids = (groups: { id: string }[]) => groups.map((group) => group.id);

describe("buildBoard lowest", () => {
  // Three cards in a, two in b and c, one in d; the `only` lane holds one of each.
  const issues = [
    makeIssue({ number: 1, labels: ["a", "b", "c", "d"].map(label) }),
    makeIssue({ number: 2, labels: ["a", "b", "c"].map(label) }),
    makeIssue({ number: 3, labels: [label("a")] }),
  ];
  const lowest = (unranked: string[]) =>
    buildBoard(
      snapshot(issues),
      {
        ...DASHBOARD,
        swimlanes: [makeLane({ id: "all" }), makeLane({ id: "only", filter: "label:d" })],
        columns: ["a", "b", "c", "d"].map((id) =>
          makeColumn({ id, filter: `label:${id}`, unranked: unranked.includes(id) }),
        ),
      },
      EVERYONE,
    ).lowest;

  it("names each lane's lowest ranked columns, ties included", () => {
    expect(lowest([])).toEqual({ all: ["d"], only: [] });
    expect(lowest(["d"]).all).toEqual(["b", "c"]);
  });

  it("names none when every ranked column ties or none ranks", () => {
    expect(lowest(["a", "d"]).all).toEqual([]);
    expect(lowest(["a", "b", "c", "d"]).all).toEqual([]);
  });
});

describe("laneRows", () => {
  it("joins adjacent fluid lanes and keeps a solid lane alone", () => {
    const lanes = [
      { id: "a", fluid: false },
      { id: "b", fluid: true },
      { id: "c", fluid: true },
      { id: "d", fluid: false },
      { id: "e", fluid: true },
    ];
    expect(laneRows(lanes).map((row) => row.map((lane) => lane.id))).toEqual([
      ["a"],
      ["b", "c"],
      ["d"],
      ["e"],
    ]);
  });
});

describe("placeIn", () => {
  it("takes every group that matches, an empty filter matching all", () => {
    const groups = compile([
      { id: "a", filter: "label:x" },
      { id: "b", filter: "label:y" },
      { id: "all", filter: "" },
    ]);
    expect(ids(placeIn(groups, hitting("y", "x")))).toEqual(["a", "b", "all"]);
    expect(ids(placeIn(groups, hitting("y")))).toEqual(["b", "all"]);
  });

  it("returns nothing without a match and without `other`", () => {
    expect(placeIn(compile([{ id: "a", filter: "label:x" }]), () => false)).toEqual([]);
  });
});

describe("isBlocked", () => {
  it("prefers the cached blocker state over the snapshot", () => {
    const blocker = makeIssue({ number: 1, state: "CLOSED" });
    const issue = makeIssue({
      number: 2,
      blockedBy: [{ repo: REPO, number: 1, state: "OPEN" }],
      blockedByTotal: 1,
    });
    expect(isBlocked(issue, new Map([["acme/app#1", blocker]]))).toBe(false);
    expect(isBlocked(issue, new Map())).toBe(true);
  });

  it("blocks a sub-issue while its parent is open, preferring the cached parent state", () => {
    const parent = { repo: REPO, number: 1, state: "OPEN" as const };
    const issue = makeIssue({ number: 2, parent });
    expect(isBlocked(issue, new Map())).toBe(true);
    const closed = makeIssue({ number: 1, state: "CLOSED" });
    expect(isBlocked(issue, new Map([["acme/app#1", closed]]))).toBe(false);
    expect(
      isBlocked(makeIssue({ number: 3, parent: { ...parent, state: "CLOSED" } }), new Map()),
    ).toBe(false);
  });

  it("treats a truncated blocker list as blocked", () => {
    const issue = makeIssue({ number: 2, blockedBy: [], blockedByTotal: 25 });
    expect(isBlocked(issue, new Map())).toBe(true);
  });
});

const ref = (number: number) => ({ repo: REPO, number, state: "OPEN" as const });
const waitsOn = (number: number) => [ref(number)];
const under = (number: number) => ({ parent: ref(number) });

describe("scopedRepos", () => {
  it("takes the repos of the users' open items and jobs that pass the dashboard filter", () => {
    const team = [label("team")];
    const issues = [
      makeIssue({ number: 1, repo: "a/1", author: "ann", labels: team }),
      makeIssue({ number: 2, repo: "a/2", author: "me", labels: team }),
      makeIssue({ number: 3, repo: "a/3", author: "me", labels: team, state: "CLOSED" }),
      makeIssue({ number: 4, repo: "a/4", author: "me" }),
      makeIssue({ number: 5, repo: "a/5", author: "bob", labels: team }),
    ];
    const jobs = [makeJob({ name: "lint", repo: "a/6", authors: ["me"] })];
    const scoped = (filter: string, users: string[]) => [
      ...scopedRepos(snapshot(issues, jobs), { filter }, { ...EVERYONE, users, viewer: "me" }),
    ];
    expect(scoped("label:team", ["@me", "ann"])).toEqual(["a/1", "a/2"]);
    expect(scoped("label:team", [])).toEqual(["a/1", "a/2", "a/5"]);
    expect(scoped("", ["@me"])).toEqual(["a/2", "a/4", "a/6"]);
    expect(scoped("is:ci-job", ["@me"])).toEqual(["a/6"]);
  });

  it("takes the PRs a user reviews", () => {
    const pulls = [
      makeIssue({ number: 1, repo: "a/1", kind: "pr", author: "ann", reviewers: ["me"] }),
      makeIssue({ number: 2, repo: "a/2", kind: "pr", author: "ann", reviewers: ["bob"] }),
    ];
    const audience = { ...EVERYONE, users: ["@me"], viewer: "me" };
    expect([...scopedRepos(snapshot(pulls), { filter: "" }, audience)]).toEqual(["a/1"]);
    expect([...scopedRepos(snapshot(pulls), { filter: "-reviewer:@me" }, audience)]).toEqual([]);
  });
});

describe("reviewing", () => {
  it("marks the PRs the viewer reviews and neither authored nor is assigned to", () => {
    const pulls = [
      makeIssue({ number: 1, kind: "pr", author: "ann", reviewers: ["me"] }),
      makeIssue({ number: 2, kind: "pr", author: "me", reviewers: ["me", "ann"] }),
      makeIssue({ number: 3, kind: "pr", author: "ann", reviewers: ["bob"] }),
      makeIssue({
        number: 4,
        kind: "pr",
        author: "ann",
        assignees: [{ login: "me", avatarUrl: "" }],
        reviewers: ["me"],
      }),
    ];
    const marked = (viewer: string | null) =>
      unmatchedItems(snapshot(pulls), [], { ...EVERYONE, viewer })
        .items.filter((card) => "reviewing" in card && card.reviewing)
        .map(numberOf);
    expect(marked("me")).toEqual([1]);
    expect(marked(null)).toEqual([]);
  });
});

describe("unmatchedItems", () => {
  it("lists the users' open items no dashboard places, newest first", () => {
    const narrow = {
      ...DASHBOARD,
      id: "narrow",
      filter: "label:team",
      columns: [makeColumn({ id: "doing", name: "Doing", filter: "label:phase:doing" })],
    };
    const wide = { ...DASHBOARD, id: "wide", filter: "label:infra" };
    const mine = { author: "me" };
    const issues = [
      makeIssue({ number: 1, ...mine, labels: [label("team"), label("phase:doing")] }),
      makeIssue({ number: 2, ...mine, labels: [label("team")] }),
      makeIssue({ number: 3, ...mine, labels: [label("infra")] }),
      makeIssue({ number: 4, ...mine }),
      makeIssue({ number: 5, ...mine, state: "CLOSED" }),
      makeIssue({ number: 6, author: "bob" }),
      // In a lane that hides it as blocked, by an item outside the users.
      makeIssue({
        number: 7,
        ...mine,
        labels: [label("infra"), label("prio:low")],
        blockedBy: waitsOn(8),
        blockedByTotal: 1,
      }),
      makeIssue({ number: 8, author: "bob" }),
    ];
    const unmatched = unmatchedItems(snapshot(issues), [narrow, wide], {
      ...EVERYONE,
      users: ["@me"],
      viewer: "me",
    }).items;
    expect(unmatched.map(numberOf)).toEqual([4, 2]);
  });

  it("treats an epic like any other issue", () => {
    const board = {
      ...DASHBOARD,
      columns: [makeColumn({ id: "doing", name: "Doing", filter: "label:x" })],
    };
    const issues = [makeIssue({ number: 1, labels: [label("epic")] }), makeIssue({ number: 2 })];
    expect(unmatchedItems(snapshot(issues), [board], EVERYONE).items.map(numberOf)).toEqual([2, 1]);
  });

  it("drops hidden repos after placement, so their items still count", () => {
    const dashboard = {
      ...DASHBOARD,
      swimlanes: [makeLane({ id: "all" })],
      columns: [
        makeColumn({ id: "review", name: "Review", filter: "has:pr" }),
        makeColumn({ id: "blocking", name: "Blocking", filter: "is:blocking" }),
      ],
    };
    const lib = { repo: "acme/lib" };
    const issues = [
      makeIssue({ number: 1 }),
      makeIssue({ number: 2 }),
      makeIssue({ number: 3 }),
      makeIssue({ number: 10, ...lib, kind: "pr", linked: [{ repo: REPO, number: 1 }] }),
      makeIssue({ number: 11, ...lib, blockedBy: waitsOn(2), blockedByTotal: 1 }),
    ];
    const unmatched = (hidden: string[]) =>
      unmatchedItems(snapshot(issues), [dashboard], { ...EVERYONE, hidden }).items.map(numberOf);
    expect(unmatched([])).toEqual([11, 10, 3]);
    expect(unmatched(["acme/lib"])).toEqual([3]);
  });

  it("lists every open item when no dashboard has a swimlane", () => {
    const dashboard = { ...DASHBOARD, swimlanes: [] };
    const unmatched = unmatchedItems(
      snapshot([makeIssue({ number: 1 })]),
      [dashboard],
      EVERYONE,
    ).items;
    expect(unmatched.map(numberOf)).toEqual([1]);
  });

  it("keeps only the items that pass the filter", () => {
    const dashboard = { ...DASHBOARD, swimlanes: [] };
    const issues = [makeIssue({ number: 1 }), makeIssue({ number: 2, kind: "pr" })];
    const unmatched = unmatchedItems(snapshot(issues), [dashboard], {
      ...EVERYONE,
      query: { filter: "is:pr" },
    }).items;
    expect(unmatched.map(numberOf)).toEqual([2]);
  });

  it("applies the filter to CI jobs", () => {
    const dashboard = { ...DASHBOARD, swimlanes: [] };
    const unmatched = (filter: string) =>
      unmatchedItems(
        snapshot([makeIssue({ number: 1 })], [makeJob({ name: "lint" })]),
        [dashboard],
        { ...EVERYONE, query: { filter } },
      ).items.map(numberOf);
    expect(unmatched("is:ci-job")).toEqual(["lint"]);
    expect(unmatched("-is:ci-job")).toEqual([1]);
  });

  it("resolves `has:pr` against PRs the filter drops", () => {
    const dashboard = { ...DASHBOARD, swimlanes: [] };
    const issues = [
      makeIssue({ number: 1 }),
      makeIssue({ number: 2, kind: "pr", linked: [{ repo: REPO, number: 1 }] }),
    ];
    const unmatched = unmatchedItems(snapshot(issues), [dashboard], {
      ...EVERYONE,
      query: { filter: "has:pr" },
    });
    expect(unmatched.items.map(numberOf)).toEqual([1]);
  });

  it("offers every unmatched item's labels and repos, filtered out or not, once per label", () => {
    const dashboard = { ...DASHBOARD, swimlanes: [] };
    const issues = [
      makeIssue({ number: 1, repo: "acme/lib", labels: [label("Bug")] }),
      makeIssue({ number: 2, kind: "pr", labels: [label("bug")] }),
    ];
    const { offer } = unmatchedItems(snapshot(issues), [dashboard], {
      ...EVERYONE,
      query: { filter: "is:pr" },
    });
    expect(offer.labels).toEqual(["Bug"]);
    expect(offer.repos).toEqual(["acme/app", "acme/lib"]);
  });
});

const INBOX: InboxDashboard = {
  type: "inbox",
  id: "inbox",
  name: "Inbox",
  filter: "",
  sort: { by: "updated", dir: "desc" },
  closedDays: 0,
  groups: [
    { id: "fix", name: "Fix", filter: "is:pr is:ci:failed", collapsed: false },
    { id: "bugs", name: "Bugs", filter: "label:bug", collapsed: true },
  ],
};

const grouped = (inbox: ReturnType<typeof buildInbox>) =>
  Object.fromEntries(Object.entries(inbox.groups).map(([id, cards]) => [id, cards.map(numberOf)]));

describe("buildInbox", () => {
  const issues = [
    makeIssue({ number: 1, kind: "pr", statuses: ["is:ci:failed"], labels: [label("bug")] }),
    makeIssue({ number: 2, labels: [label("bug"), label("ui")] }),
    makeIssue({ number: 3, labels: [label("bug")] }),
    makeIssue({ number: 4 }),
    makeIssue({ number: 5, labels: [label("bug")], state: "CLOSED" }),
  ];

  it("puts each item in the first group it matches, in sort order, dropping the rest", () => {
    const inbox = buildInbox(snapshot(issues), INBOX, EVERYONE);
    expect(grouped(inbox)).toEqual({ fix: [1], bugs: [3, 2] });
    expect(inbox.total).toBe(3);
  });

  it("keeps items closed within the window, matched by is:closed", () => {
    const now = new Date("2026-05-10T00:00:00Z");
    const all = [
      ...issues,
      makeIssue({ number: 6, state: "CLOSED", closedAt: "2026-05-08T00:00:00Z" }),
      makeIssue({ number: 7, state: "CLOSED", closedAt: "2026-05-01T00:00:00Z" }),
    ];
    const groups = [{ id: "done", name: "Done", filter: "is:closed", collapsed: false }];
    const inbox = buildInbox(
      snapshot(all),
      { ...INBOX, closedDays: 7, groups },
      { ...EVERYONE, now },
    );
    expect(grouped(inbox)).toEqual({ done: [6] });
    expect(grouped(buildInbox(snapshot(all), { ...INBOX, groups }, { ...EVERYONE, now }))).toEqual({
      done: [],
    });
  });

  it("gives `other` whatever reaches its group", () => {
    const groups = [
      ...INBOX.groups,
      { id: "rest", name: "Rest", filter: "other", collapsed: false },
    ];
    expect(grouped(buildInbox(snapshot(issues), { ...INBOX, groups }, EVERYONE)).rest).toEqual([4]);
  });

  it("applies the dashboard filter, URL filters, sort and hidden repos", () => {
    const lib = makeIssue({ number: 6, repo: "acme/lib", labels: [label("bug")] });
    const all = [...issues, lib];
    const scoped = { ...INBOX, filter: "-is:pr" };
    expect(grouped(buildInbox(snapshot(all), scoped, EVERYONE))).toEqual({
      fix: [],
      bugs: [6, 3, 2],
    });
    expect(
      grouped(buildInbox(snapshot(all), scoped, { ...EVERYONE, query: { label: "ui" } })),
    ).toEqual({
      fix: [],
      bugs: [2],
    });
    const hidden = buildInbox(snapshot(all), scoped, {
      ...EVERYONE,
      query: { dir: "asc" },
      hidden: ["acme/lib"],
    });
    expect(grouped(hidden).bugs).toEqual([2, 3]);
    expect(hidden.repos).toEqual(["acme/app", "acme/lib"]);
    expect(hidden.hidden).toEqual(["acme/lib"]);
  });

  it("strips the labels groups ask for from cards and filter options", () => {
    const inbox = buildInbox(snapshot(issues), INBOX, EVERYONE);
    expect(inbox.labels).toEqual(["ui"]);
    expect(asIssue(inbox.groups.bugs?.find((card) => numberOf(card) === 2))?.labels).toEqual([
      label("ui"),
    ]);
  });

  it("groups failed CI jobs like issues and offers their names", () => {
    const groups = [
      { id: "ci", name: "CI", filter: "is:ci-job job:lint", collapsed: false },
      ...INBOX.groups,
    ];
    const jobs = [makeJob({ name: "lint" }), makeJob({ name: "test" })];
    const inbox = buildInbox(snapshot(issues, jobs), { ...INBOX, groups }, EVERYONE);
    expect(grouped(inbox)).toEqual({ ci: ["lint"], fix: [1], bugs: [3, 2] });
    expect(inbox.jobs).toEqual(["lint", "test"]);
    const filtered = buildInbox(
      snapshot(issues, jobs),
      { ...INBOX, groups },
      { ...EVERYONE, query: { job: "lint" } },
    );
    expect(grouped(filtered)).toEqual({ ci: ["lint"], fix: [], bugs: [] });
  });

  it("counts inbox groups as placing items in the unmatched view", () => {
    expect(unmatchedItems(snapshot(issues), [INBOX], EVERYONE).items.map(numberOf)).toEqual([4]);
    expect(
      unmatchedItems(snapshot(issues), [{ ...INBOX, groups: [] }], EVERYONE).items,
    ).toHaveLength(4);
  });
});

describe("buildBoard", () => {
  it("places issues by lane and column labels, catch-all otherwise", () => {
    const issues = [
      makeIssue({ number: 1, labels: [label("prio:high"), label("phase:doing")] }),
      makeIssue({ number: 2, labels: [label("prio:low")] }),
      makeIssue({ number: 3, labels: [label("phase:shipped")] }),
      makeIssue({ number: 4 }),
      makeIssue({ number: 5, state: "CLOSED", labels: [label("prio:high")] }),
    ];
    const board = buildBoard(snapshot(issues), DASHBOARD, EVERYONE);
    expect(board.cells[cell("high", "doing")]?.map(numberOf)).toEqual([1]);
    expect(board.cells[cell("low", "todo")]?.map(numberOf)).toEqual([2]);
    expect(board.cells[cell("rest", "done")]?.map(numberOf)).toEqual([3]);
    expect(board.cells[cell("rest", "todo")]?.map(numberOf)).toEqual([4]);
    expect(board.laneTotals).toEqual({ high: 1, low: 1, rest: 2 });
  });

  it("places by a column that asks for every one of its labels", () => {
    const dashboard = {
      ...DASHBOARD,
      columns: [
        makeColumn({ id: "todo", name: "Todo", filter: "-label:phase:doing" }),
        makeColumn({ id: "doing", name: "Doing", filter: "label:phase:doing" }),
        makeColumn({ id: "waiting", name: "Waiting", filter: "label:phase:doing label:wait" }),
      ],
    };
    const issues = [
      makeIssue({ number: 1, labels: [label("phase:doing"), label("wait")] }),
      makeIssue({ number: 2, labels: [label("phase:doing")] }),
      makeIssue({ number: 3, labels: [label("wait")] }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, EVERYONE);
    expect(board.cells[cell("rest", "waiting")]?.map(numberOf)).toEqual([1]);
    expect(board.cells[cell("rest", "doing")]?.map(numberOf)).toEqual([2, 1]);
    expect(board.cells[cell("rest", "todo")]?.map(numberOf)).toEqual([3]);
    expect(board.labels).toEqual([]);
  });

  it("keeps only issues the listed users authored or are assigned to", () => {
    const issues = [
      makeIssue({ number: 1, author: "Ann" }),
      makeIssue({ number: 2, author: "bob", assignees: [{ login: "cid", avatarUrl: "" }] }),
      makeIssue({ number: 3, author: "dan" }),
      makeIssue({ number: 4, author: "renovate" }),
    ];
    const users = (list: string[], viewer: string | null = null) =>
      numbers(buildBoard(snapshot(issues), DASHBOARD, { ...EVERYONE, users: list, viewer }));
    expect(users(["ann", "cid"])).toEqual([2, 1]);
    expect(users(["@ME", "ann"], "dan")).toEqual([3, 1]);
    expect(users(["@me", "ann"])).toEqual([1]);
    expect(users(["@me"])).toEqual([]);
    expect(users(["renovate[bot]"])).toEqual([4]);
    expect(users([])).toEqual([4, 3, 2, 1]);
  });

  it("keeps only the viewer's authored or assigned issues under @me", () => {
    const dashboard = DASHBOARD;
    const me = { login: "me", avatarUrl: "" };
    const issues = [
      makeIssue({ number: 1, author: "me" }),
      makeIssue({ number: 2, author: "ann", assignees: [me] }),
      makeIssue({ number: 3, author: "ann", labels: [label("epic")] }),
      makeIssue({ number: 4, author: null }),
    ];
    const mine = buildBoard(snapshot(issues), dashboard, {
      ...EVERYONE,
      users: ["@me"],
      viewer: "me",
    });
    expect(numbers(mine)).toEqual([2, 1]);
    expect(mine.assignees).toEqual(["me"]);
  });

  it("gives `other` what no earlier lane took", () => {
    const dashboard = {
      ...DASHBOARD,
      swimlanes: [
        makeLane({ id: "a", filter: "label:a" }),
        makeLane({ id: "b", filter: "other label:b" }),
        makeLane({ id: "rest", filter: "other" }),
      ],
    };
    const issues = [
      makeIssue({ number: 1, labels: [label("a"), label("b")] }),
      makeIssue({ number: 2, labels: [label("b")] }),
      makeIssue({ number: 3 }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, EVERYONE);
    const lane = (id: string) => board.cells[cell(id, "todo")]?.map(numberOf);
    expect(lane("a")).toEqual([1]);
    expect(lane("b")).toEqual([2]);
    expect(lane("rest")).toEqual([3]);
  });

  it("gives a column's `other` what no column to its right took", () => {
    const dashboard = {
      ...DASHBOARD,
      columns: [
        makeColumn({ id: "rest", name: "Rest", filter: "other" }),
        makeColumn({ id: "b", name: "B", filter: "other label:b" }),
        makeColumn({ id: "a", name: "A", filter: "label:a" }),
      ],
    };
    const issues = [
      makeIssue({ number: 1, labels: [label("a"), label("b")] }),
      makeIssue({ number: 2, labels: [label("b")] }),
      makeIssue({ number: 3 }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, EVERYONE);
    const column = (id: string) => board.cells[cell("rest", id)]?.map(numberOf);
    expect(column("a")).toEqual([1]);
    expect(column("b")).toEqual([2]);
    expect(column("rest")).toEqual([3]);
  });

  it("puts pull requests in a PR swimlane and in every other lane they match", () => {
    const dashboard = {
      ...DASHBOARD,
      swimlanes: [makeLane({ id: "prs", filter: "is:pr" }), ...DASHBOARD.swimlanes],
    };
    const issues = [
      makeIssue({ number: 1, kind: "pr", labels: [label("prio:high")] }),
      makeIssue({ number: 2, labels: [label("prio:high")] }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, EVERYONE);
    expect(board.cells[cell("prs", "todo")]?.map(numberOf)).toEqual([1]);
    expect(board.cells[cell("high", "todo")]?.map(numberOf)).toEqual([2, 1]);
  });

  it("shows an issue in every lane and column it matches, counting it once", () => {
    const issues = [
      makeIssue({
        number: 1,
        labels: [label("prio:high"), label("prio:low"), label("phase:doing"), label("phase:done")],
      }),
    ];
    const board = buildBoard(snapshot(issues), DASHBOARD, EVERYONE);
    for (const lane of ["high", "low"])
      for (const column of ["doing", "done"])
        expect(board.cells[cell(lane, column)]?.map(numberOf)).toEqual([1]);
    expect(board.cells[cell("rest", "todo")]).toEqual([]);
    expect(board.laneTotals).toEqual({ high: 1, low: 1, rest: 0 });
    expect(board.columnTotals).toEqual({ todo: 0, doing: 1, done: 1 });
    expect(board.total).toBe(1);
  });

  it("shows an item once in a run of fluid lanes, in the first that shows it", () => {
    const dashboard = {
      ...DASHBOARD,
      swimlanes: [
        makeLane({ id: "a", filter: "label:a", fluid: true, hideBlocked: true }),
        makeLane({ id: "b", filter: "label:b", fluid: true }),
        makeLane({ id: "solid", filter: "label:a" }),
        makeLane({ id: "c", filter: "label:a", fluid: true }),
      ],
    };
    const issues = [
      makeIssue({ number: 1, labels: [label("a"), label("b")] }),
      makeIssue({
        number: 2,
        labels: [label("a"), label("b")],
        blockedBy: waitsOn(9),
        blockedByTotal: 1,
      }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, EVERYONE);
    expect(board.cells[cell("a", "todo")]?.map(numberOf)).toEqual([1]);
    expect(board.cells[cell("b", "todo")]?.map(numberOf)).toEqual([2]);
    // A solid lane or a later run keeps its own copy.
    expect(board.cells[cell("solid", "todo")]?.map(numberOf)).toEqual([2, 1]);
    expect(board.cells[cell("c", "todo")]?.map(numberOf)).toEqual([2, 1]);
    expect(board.columnTotals.todo).toBe(2);
  });

  it("counts by column what only fluid lanes hide, once per item", () => {
    const dashboard = {
      ...DASHBOARD,
      swimlanes: [
        makeLane({ id: "a", filter: "", fluid: true, hideBlocked: true }),
        makeLane({ id: "b", filter: "", fluid: true, hideBlocked: true }),
      ],
    };
    const blocked = makeIssue({ number: 1, blockedBy: waitsOn(9), blockedByTotal: 1 });
    const board = buildBoard(snapshot([blocked, makeIssue({ number: 2 })]), dashboard, EVERYONE);
    expect(board.fluidHiddenBlocked).toEqual({ todo: 1, doing: 0, done: 0 });
    expect(board.total).toBe(1);
  });

  it("matches PR statuses, so one lane gathers unfinished PRs", () => {
    const dashboard = {
      ...DASHBOARD,
      swimlanes: [
        makeLane({ id: "fix", filter: "is:pr is:conflicting|ci:failed|unanswered" }),
        ...DASHBOARD.swimlanes,
      ],
    };
    const issues = [
      makeIssue({ number: 1, kind: "pr", statuses: ["is:conflicting"] }),
      makeIssue({ number: 2, kind: "pr", statuses: ["is:ci:failed"] }),
      makeIssue({ number: 3, kind: "pr", statuses: ["is:unanswered"] }),
      makeIssue({ number: 4, kind: "pr" }),
      makeIssue({ number: 5, kind: "pr", labels: [label("is:conflicting")] }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, EVERYONE);
    expect(board.cells[cell("fix", "todo")]?.map(numberOf)).toEqual([3, 2, 1]);
    expect(board.cells[cell("fix", "todo")]?.map((c) => asIssue(c)?.statuses)).toEqual([
      ["is:unanswered"],
      ["is:ci:failed"],
      ["is:conflicting"],
    ]);
    expect(numbers(board)).toEqual([5, 4]);
  });

  it("matches has:pr on issues an open PR closes, whoever's the PR", () => {
    const dashboard = {
      ...DASHBOARD,
      swimlanes: [makeLane({ id: "review", filter: "is:issue has:pr" }), ...DASHBOARD.swimlanes],
    };
    const alice = { author: "alice" };
    const issues = [
      makeIssue({ number: 1, ...alice }),
      makeIssue({ number: 2, ...alice }),
      makeIssue({ number: 3, ...alice }),
      makeIssue({ number: 4, ...alice, labels: [label("has:pr")] }),
      makeIssue({ number: 10, kind: "pr", author: "bob", linked: [{ repo: REPO, number: 1 }] }),
      makeIssue({
        number: 11,
        kind: "pr",
        state: "CLOSED",
        linked: [{ repo: REPO, number: 2 }],
      }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, { ...EVERYONE, users: ["alice"] });
    expect(
      board.cells[cell("review", "todo")]?.map((c) => [numberOf(c), asIssue(c)?.hasPr]),
    ).toEqual([[1, true]]);
  });

  it("matches has:pr on every ancestor of an issue an open PR closes", () => {
    const dashboard = {
      ...DASHBOARD,
      swimlanes: [makeLane({ id: "review", filter: "is:issue has:pr" }), ...DASHBOARD.swimlanes],
    };
    const issues = [
      makeIssue({ number: 1 }),
      makeIssue({ number: 2, ...under(1) }),
      makeIssue({ number: 3, ...under(2) }),
      makeIssue({ number: 4 }),
      makeIssue({ number: 5, ...under(4), state: "CLOSED" }),
      makeIssue({ number: 6 }),
      makeIssue({ number: 7, ...under(6) }),
      makeIssue({ number: 10, kind: "pr", linked: [{ repo: REPO, number: 3 }] }),
      makeIssue({ number: 11, kind: "pr", linked: [{ repo: REPO, number: 5 }] }),
      makeIssue({ number: 12, kind: "pr", state: "CLOSED", linked: [{ repo: REPO, number: 7 }] }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, EVERYONE);
    expect(
      board.cells[cell("review", "todo")]?.map((c) => [numberOf(c), asIssue(c)?.hasPr]),
    ).toEqual([
      [4, true],
      [3, true],
      [2, true],
      [1, true],
    ]);
  });

  it("shows items closed within the window, which count for nothing open", () => {
    const now = new Date("2026-05-10T00:00:00Z");
    const recently = { state: "CLOSED" as const, closedAt: "2026-05-09T00:00:00Z" };
    const issues = [
      makeIssue({ number: 1 }),
      makeIssue({ number: 2, ...recently }),
      makeIssue({ number: 3, state: "CLOSED", closedAt: "2026-04-01T00:00:00Z" }),
      makeIssue({ number: 4, state: "CLOSED", closedAt: null }),
      makeIssue({ number: 5, kind: "pr", ...recently, linked: [{ repo: REPO, number: 1 }] }),
    ];
    const dashboard = {
      ...DASHBOARD,
      closedDays: 7,
      columns: [
        makeColumn({ id: "todo", name: "Todo", filter: "other" }),
        makeColumn({ id: "done", name: "Done", filter: "is:closed" }),
      ],
    };
    const board = buildBoard(snapshot(issues), dashboard, { ...EVERYONE, now });
    expect(board.cells[cell("rest", "done")]?.map(numberOf)).toEqual([5, 2]);
    expect(board.cells[cell("rest", "done")]?.map((c) => asIssue(c)?.state)).toEqual([
      "CLOSED",
      "CLOSED",
    ]);
    expect(asIssue(board.cells[cell("rest", "todo")]?.[0])).toMatchObject({
      number: 1,
      hasPr: false,
    });
    const openOnly = buildBoard(
      snapshot(issues),
      { ...dashboard, closedDays: 0 },
      { ...EVERYONE, now },
    );
    expect(openOnly.total).toBe(1);
  });

  it("leaves out issues that fit no group when an axis has no catch-all", () => {
    const dashboard = {
      ...DASHBOARD,
      columns: [makeColumn({ id: "doing", name: "Doing", filter: "label:phase:doing" })],
    };
    const board = buildBoard(snapshot([makeIssue({ number: 1 })]), dashboard, EVERYONE);
    expect(board.total).toBe(0);
    expect(board.laneTotals.rest).toBe(0);
  });

  it("hides blocked issues only in lanes that ask for it", () => {
    const blockedBy = [{ repo: REPO, number: 9, state: "OPEN" as const }];
    const issues = [
      makeIssue({ number: 1, labels: [label("prio:high")], blockedBy, blockedByTotal: 1 }),
      makeIssue({ number: 2, labels: [label("prio:low")], blockedBy, blockedByTotal: 1 }),
      makeIssue({ number: 9 }),
    ];
    const board = buildBoard(snapshot(issues), DASHBOARD, EVERYONE);
    expect(board.cells[cell("high", "todo")]?.[0]).toMatchObject({ number: 1, blocked: true });
    expect(board.cells[cell("low", "todo")]).toEqual([]);
    expect(board.hiddenBlocked).toEqual({ high: 0, low: 1, rest: 0 });
  });

  it("never counts a closed issue as blocked", () => {
    const now = new Date("2026-05-10T00:00:00Z");
    const issues = [
      makeIssue({
        number: 1,
        labels: [label("prio:low")],
        state: "CLOSED",
        closedAt: "2026-05-09T00:00:00Z",
        blockedBy: waitsOn(9),
        blockedByTotal: 1,
      }),
      makeIssue({ number: 9 }),
    ];
    const dashboard = { ...DASHBOARD, closedDays: 7 };
    const board = buildBoard(snapshot(issues), dashboard, { ...EVERYONE, now });
    expect(board.cells[cell("low", "todo")]?.[0]).toMatchObject({ number: 1, blocked: false });
    expect(board.hiddenBlocked.low).toBe(0);
  });

  it("never counts a closed issue as blocking or as having a PR", () => {
    const now = new Date("2026-05-10T00:00:00Z");
    const recently = { state: "CLOSED" as const, closedAt: "2026-05-09T00:00:00Z" };
    const issues = [
      makeIssue({ number: 1, blockedBy: waitsOn(2), blockedByTotal: 1 }),
      makeIssue({ number: 2, ...recently }),
      makeIssue({ number: 3, ...recently }),
      makeIssue({ number: 4, kind: "pr", linked: [{ repo: REPO, number: 3 }] }),
    ];
    const dashboard = {
      ...DASHBOARD,
      closedDays: 7,
      columns: [
        makeColumn({ id: "blocking", name: "Blocking", filter: "is:blocking" }),
        makeColumn({ id: "review", name: "Review", filter: "has:pr" }),
        makeColumn({ id: "rest", name: "Rest", filter: "other" }),
      ],
    };
    const board = buildBoard(snapshot(issues), dashboard, { ...EVERYONE, now });
    expect(board.cells[cell("rest", "blocking")]).toEqual([]);
    expect(board.cells[cell("rest", "review")]).toEqual([]);
    expect(board.cells[cell("rest", "rest")]?.map(numberOf)).toEqual(
      expect.arrayContaining([2, 3]),
    );
  });

  it("drops a closed PR's statuses, which no longer refresh", () => {
    const now = new Date("2026-05-10T00:00:00Z");
    const statuses = ["is:ci:failed" as const];
    const issues = [
      makeIssue({ number: 1, kind: "pr", statuses }),
      makeIssue({
        number: 2,
        kind: "pr",
        statuses,
        state: "CLOSED",
        closedAt: "2026-05-09T00:00:00Z",
      }),
    ];
    const dashboard = {
      ...DASHBOARD,
      closedDays: 7,
      columns: [
        makeColumn({ id: "failing", name: "Failing", filter: "is:ci:failed" }),
        makeColumn({ id: "rest", name: "Rest", filter: "other" }),
      ],
    };
    const board = buildBoard(snapshot(issues), dashboard, { ...EVERYONE, now });
    expect(board.cells[cell("rest", "failing")]?.map(numberOf)).toEqual([1]);
    expect(asIssue(board.cells[cell("rest", "rest")]?.[0])).toMatchObject({
      number: 2,
      statuses: [],
    });
  });

  it("shows an issue whose blocker is closed in the cache", () => {
    const issues = [
      makeIssue({
        number: 2,
        labels: [label("prio:low")],
        blockedBy: [{ repo: REPO, number: 1, state: "OPEN" }],
        blockedByTotal: 1,
      }),
      makeIssue({ number: 1, state: "CLOSED" }),
    ];
    const board = buildBoard(snapshot(issues), DASHBOARD, EVERYONE);
    expect(board.cells[cell("low", "todo")]?.[0]).toMatchObject({ number: 2, blocked: false });
  });

  it("strips structural labels from cards and filter options", () => {
    const issue = makeIssue({
      number: 1,
      labels: [label("prio:high"), label("phase:doing"), label("bug")],
      assignees: [{ login: "ann", avatarUrl: "" }],
    });
    const board = buildBoard(snapshot([issue]), DASHBOARD, EVERYONE);
    const card = asIssue(board.cells[cell("high", "doing")]?.[0]);
    expect(card?.labels.map((l) => l.name)).toEqual(["bug"]);
    expect(board.labels).toEqual(["bug"]);
    expect(board.assignees).toEqual(["ann"]);
  });

  it("matches structural labels whatever their case", () => {
    const issues = [
      makeIssue({ number: 2, labels: [label("Prio:High"), label("Bug")] }),
      makeIssue({ number: 3, labels: [label("bug")] }),
    ];
    const board = buildBoard(snapshot(issues), DASHBOARD, EVERYONE);
    expect(asIssue(board.cells[cell("high", "todo")]?.[0])?.labels.map((l) => l.name)).toEqual([
      "Bug",
    ]);
    expect(board.labels).toEqual(["Bug"]);
    expect(shown(issues, { label: "BUG" })).toEqual([3]);
  });

  it("matches is:blocking on items an open issue waits on, and @me as the viewer", () => {
    const dashboard = {
      ...DASHBOARD,
      swimlanes: [
        makeLane({ id: "blocking", filter: "is:blocking" }),
        makeLane({ id: "mine", filter: "user:@me" }),
        ...DASHBOARD.swimlanes,
      ],
    };
    const issues = [
      makeIssue({ number: 1 }),
      makeIssue({ number: 2, blockedBy: waitsOn(1), blockedByTotal: 1 }),
      makeIssue({ number: 3 }),
      makeIssue({ number: 4, state: "CLOSED", blockedBy: waitsOn(3), blockedByTotal: 1 }),
      makeIssue({ number: 5, author: "me" }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, { ...EVERYONE, viewer: "me" });
    expect(board.cells[cell("blocking", "todo")]?.map(numberOf)).toEqual([1]);
    expect(board.cells[cell("mine", "todo")]?.map(numberOf)).toEqual([5]);
    expect(numbers(board)).toEqual([3, 2]);
  });

  it("matches is:blocking on an open parent of an open sub-issue", () => {
    const dashboard = {
      ...DASHBOARD,
      swimlanes: [makeLane({ id: "blocking", filter: "is:blocking" }), ...DASHBOARD.swimlanes],
    };
    const issues = [
      makeIssue({ number: 1 }),
      makeIssue({ number: 2, parent: { repo: REPO, number: 1, state: "OPEN" } }),
      makeIssue({ number: 3 }),
      makeIssue({ number: 4, state: "CLOSED", parent: { repo: REPO, number: 3, state: "OPEN" } }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, EVERYONE);
    expect(board.cells[cell("blocking", "todo")]?.map(numberOf)).toEqual([1]);
  });

  it("sorts cells by the dashboard sort, overridable per request", () => {
    const issues = [makeIssue({ number: 1 }), makeIssue({ number: 3 }), makeIssue({ number: 2 })];
    const byDefault = buildBoard(snapshot(issues), DASHBOARD, EVERYONE);
    expect(byDefault.cells[cell("rest", "todo")]?.map(numberOf)).toEqual([3, 2, 1]);
    const asc = buildBoard(snapshot(issues), DASHBOARD, {
      ...EVERYONE,
      query: { sort: "created", dir: "asc" },
    });
    expect(asc.cells[cell("rest", "todo")]?.map(numberOf)).toEqual([1, 2, 3]);
    expect(asc.sort).toEqual({ by: "created", dir: "asc" });
  });

  it("applies text, assignee and label filters together", () => {
    const issues = [
      makeIssue({
        number: 1,
        title: "Login form",
        labels: [label("bug")],
        assignees: [{ login: "ann", avatarUrl: "" }],
      }),
      makeIssue({ number: 2, title: "Login page", labels: [label("bug")] }),
      makeIssue({ number: 3, title: "Logout", assignees: [{ login: "ann", avatarUrl: "" }] }),
    ];
    expect(shown(issues, { q: "login" })).toEqual([2, 1]);
    expect(shown(issues, { q: "3" })).toEqual([3]);
    expect(shown(issues, { assignee: "ann" })).toEqual([3, 1]);
    expect(shown(issues, { label: "bug" })).toEqual([2, 1]);
    expect(shown(issues, { q: "login", assignee: "ann" })).toEqual([1]);
  });

  it("filters by issue type in any case, which hides every PR and CI job", () => {
    const issues = [
      makeIssue({ number: 1, issueType: "Bug" }),
      makeIssue({ number: 2, issueType: "Task" }),
      makeIssue({ number: 3 }),
      makeIssue({ number: 4, issueType: "Bug" }),
      makeIssue({ number: 5, kind: "pr" }),
    ];
    const board = buildBoard(snapshot(issues, [makeJob({ name: "lint" })]), DASHBOARD, {
      ...EVERYONE,
      query: { type: "BUG" },
    });
    expect(numbers(board)).toEqual([4, 1]);
  });

  it("offers each issue type once, in the first spelling seen", () => {
    const issues = [
      makeIssue({ number: 1, issueType: "Bug" }),
      makeIssue({ number: 2, issueType: "Task" }),
      makeIssue({ number: 3, issueType: "bug" }),
    ];
    const board = buildBoard(snapshot(issues, [makeJob({ name: "lint" })]), DASHBOARD, EVERYONE);
    expect(board.types).toEqual(["Bug", "Task"]);
  });

  it("offers each CI job once, in the first spelling seen", () => {
    const jobs = [makeJob({ name: "Lint" }), makeJob({ name: "lint", branch: "feat/y" })];
    const board = buildBoard(snapshot([], jobs), DASHBOARD, EVERYONE);
    expect(board.jobs).toEqual(["Lint"]);
  });

  it("selects the offered spelling of a filter in any case", () => {
    const issues = [makeIssue({ number: 1, issueType: "Bug", labels: [label("Bug")] })];
    const jobs = [makeJob({ name: "lint" })];
    const query = { label: "BUG", type: "bug", job: "LINT" };
    const board = buildBoard(snapshot(issues, jobs), DASHBOARD, { ...EVERYONE, query });
    expect(board.selected).toEqual({ label: "Bug", type: "Bug", job: "lint" });
    expect(board.labels).toEqual(["Bug"]);
  });

  it("offers and selects a filter value no item carries", () => {
    const issues = [makeIssue({ number: 1, issueType: "Bug", labels: [label("bug")] })];
    const query = { label: "wontfix", type: "Epic", job: "lint" };
    const board = buildBoard(snapshot(issues), DASHBOARD, { ...EVERYONE, query });
    expect(board.selected).toEqual(query);
    expect(board.labels).toEqual(["bug", "wontfix"]);
    expect(board.types).toEqual(["Bug", "Epic"]);
    expect(board.jobs).toEqual(["lint"]);
  });

  it("selects nothing without a filter", () => {
    const board = buildBoard(snapshot([makeIssue({ number: 1 })]), DASHBOARD, EVERYONE);
    expect(board.selected).toEqual({ label: "", type: "", job: "" });
  });

  it("shows each issue's type on its card", () => {
    const issues = [
      makeIssue({ number: 1, issueType: "Bug" }),
      makeIssue({ number: 2, issueType: "Task" }),
      makeIssue({ number: 3 }),
      makeIssue({ number: 4, issueType: "Bug" }),
    ];
    const board = buildBoard(snapshot(issues), DASHBOARD, EVERYONE);
    const cards = board.cells[cell("rest", "todo")]!;
    expect(cards.map((c) => c.kind !== "ci-job" && c.issueType)).toEqual([
      "Bug",
      null,
      "Task",
      "Bug",
    ]);
  });

  it("places pull requests next to issues", () => {
    const issues = [makeIssue({ number: 1 }), makeIssue({ number: 2, kind: "pr" })];
    const board = buildBoard(snapshot(issues), DASHBOARD, EVERYONE);
    expect(board.cells[cell("rest", "todo")]?.map((c) => c.kind)).toEqual(["pr", "issue"]);
  });

  it("ignores hidden repos not on the dashboard", () => {
    const issues = [makeIssue({ number: 1 }), makeIssue({ number: 10, repo: "acme/other" })];
    const board = buildBoard(snapshot(issues), DASHBOARD, {
      ...EVERYONE,
      hidden: ["acme/gone"],
    });
    expect(numbers(board)).toEqual([10, 1]);
    expect(board.hidden).toEqual([]);
  });

  it("narrows to the dashboard filter, hiding the labels it asks for", () => {
    const dashboard = { ...DASHBOARD, filter: "repo:acme/other OR user:@me label:team" };
    const issues = [
      makeIssue({ number: 1, labels: [label("team")] }),
      makeIssue({ number: 2, author: "me", labels: [label("team")] }),
      makeIssue({ number: 3, repo: "acme/other" }),
      makeIssue({ number: 4, author: "me" }),
    ];
    const board = buildBoard(snapshot(issues), dashboard, { ...EVERYONE, viewer: "me" });
    expect(numbers(board)).toEqual([3, 2]);
    expect(asIssue(board.cells[cell("rest", "todo")]?.[1])?.labels).toEqual([]);
    expect(board.repos).toEqual(["acme/app", "acme/other"]);
  });

  it("lists the repos among the dashboard's items, shown or not", () => {
    const issues = [
      makeIssue({ number: 1, repo: "acme/b" }),
      makeIssue({ number: 2, repo: "acme/a" }),
      makeIssue({ number: 3, repo: "acme/c", state: "CLOSED" }),
    ];
    expect(
      buildBoard(snapshot(issues), DASHBOARD, { ...EVERYONE, hidden: ["acme/b"] }).repos,
    ).toEqual(["acme/a", "acme/b"]);
  });

  it("hides repos switched off in the nav", () => {
    const issues = [makeIssue({ number: 1 }), makeIssue({ number: 2, repo: "acme/other" })];
    expect(shown(issues, {}, ["acme/other", "acme/gone"])).toEqual([1]);
    expect(shown(issues, {}, [REPO, "acme/other"])).toEqual([]);
  });
});

const jobs = [
  makeJob({ name: "test" }),
  makeJob({
    name: "lint",
    branch: "fix/y",
    authors: ["bob"],
    assignees: [{ login: "cy", avatarUrl: "https://avatars/cy" }],
  }),
];
/** Names of the job cards in the catch-all cell under `query`. */
const shownJobs = (query: Filters, hidden: string[] = []) =>
  buildBoard(snapshot([], jobs), DASHBOARD, { ...EVERYONE, query, hidden }).cells[
    cell("rest", "todo")
  ]?.map(numberOf);

describe("CI jobs", () => {
  it("lands on the grid like an issue, sorted with the issues", () => {
    const board = buildBoard(snapshot([makeIssue({ number: 1 })], jobs), DASHBOARD, EVERYONE);
    expect(board.cells[cell("rest", "todo")]?.map(numberOf)).toEqual(["test", "lint", 1]);
    expect(board.total).toBe(3);
    expect(board.cells[cell("rest", "todo")]?.[0]).toMatchObject({
      kind: "ci-job",
      branch: "feat/x",
      failedAt: "2026-02-15T00:00:00Z",
    });
  });

  it("shows only the jobs of branches the global users have commits in", () => {
    const mine = buildBoard(snapshot([], jobs), DASHBOARD, {
      ...EVERYONE,
      users: ["@me"],
      viewer: "bob",
    });
    expect(mine.cells[cell("rest", "todo")]?.map(numberOf)).toEqual(["lint"]);
  });

  it("follows the dashboard filter and the swimlanes", () => {
    const lanes = [
      makeLane({ id: "ci", filter: "is:ci-job job:lint" }),
      makeLane({ id: "rest", filter: "other" }),
    ];
    const board = buildBoard(snapshot([], jobs), { ...DASHBOARD, swimlanes: lanes }, EVERYONE);
    expect(board.cells[cell("ci", "todo")]?.map(numberOf)).toEqual(["lint"]);
    const scoped = { ...DASHBOARD, filter: "-is:ci-job" };
    expect(buildBoard(snapshot([], jobs), scoped, EVERYONE).total).toBe(0);
  });

  it("matches the text filter on job and branch names", () => {
    expect(shownJobs({ q: "FIX/" })).toEqual(["lint"]);
    expect(shownJobs({ q: "test" })).toEqual(["test"]);
    expect(shownJobs({}, [REPO])).toEqual([]);
  });

  it("takes the PR's assignees as assignees, not as authors", () => {
    const matching = (filter: string) =>
      buildBoard(snapshot([], jobs), { ...DASHBOARD, filter }, EVERYONE).cells[
        cell("rest", "todo")
      ]?.map(numberOf);
    expect(matching("assignee:cy")).toEqual(["lint"]);
    expect(matching("user:cy")).toEqual(["lint"]);
    expect(matching("author:cy")).toEqual([]);
    expect(matching("assignee:bob")).toEqual([]);
    const mine = buildBoard(snapshot([], jobs), DASHBOARD, {
      ...EVERYONE,
      users: ["@me"],
      viewer: "cy",
    });
    expect(mine.cells[cell("rest", "todo")]).toMatchObject([
      { name: "lint", assignees: [{ login: "cy", avatarUrl: "https://avatars/cy" }] },
    ]);
  });

  it("shows an assignee's jobs under the assignee filter, and offers the assignee", () => {
    expect(shownJobs({ assignee: "cy" })).toEqual(["lint"]);
    expect(shownJobs({ assignee: "bob" })).toEqual([]);
    expect(buildBoard(snapshot([], jobs), DASHBOARD, EVERYONE).assignees).toEqual(["cy"]);
  });

  it("filters by job name in any case, which hides every issue, and lists the names", () => {
    const issues = [makeIssue({ number: 1 })];
    const board = buildBoard(snapshot(issues, jobs), DASHBOARD, {
      ...EVERYONE,
      query: { job: "LINT" },
    });
    expect(board.cells[cell("rest", "todo")]?.map(numberOf)).toEqual(["lint"]);
    expect(board.jobs).toEqual(["lint", "test"]);
  });

  it("takes its open PR's labels for filters, facets and the card", () => {
    const pr = makeIssue({ number: 7, kind: "pr", labels: [label("team-a"), label("bug")] });
    const withPr = [
      makeJob({ name: "lint", pr: { number: 7, url: pr.url, closedAt: null } }),
      ...jobs,
    ];
    const lanes = [
      makeLane({ id: "a", filter: "label:team-a" }),
      makeLane({ id: "rest", filter: "other" }),
    ];
    const dashboard = { ...DASHBOARD, swimlanes: lanes, filter: "is:ci-job" };
    const board = buildBoard(snapshot([pr], withPr), dashboard, EVERYONE);
    expect(board.cells[cell("a", "todo")]?.map(numberOf)).toEqual(["lint"]);
    expect(board.cells[cell("a", "todo")]?.[0]?.labels.map((l) => l.name)).toEqual(["bug"]);
    expect(board.labels).toEqual(["bug"]);
    const filtered = buildBoard(snapshot([pr], withPr), dashboard, {
      ...EVERYONE,
      query: { label: "BUG" },
    });
    expect(filtered.total).toBe(1);
  });

  it("takes no labels from a closed PR", () => {
    const closedAt = "2026-05-09T00:00:00Z";
    const pr = makeIssue({
      number: 7,
      kind: "pr",
      state: "CLOSED",
      closedAt,
      labels: [label("bug")],
    });
    const withPr = [makeJob({ name: "lint", pr: { number: 7, url: pr.url, closedAt } })];
    const dashboard = { ...DASHBOARD, filter: "is:ci-job", closedDays: 7 };
    const board = buildBoard(snapshot([pr], withPr), dashboard, {
      ...EVERYONE,
      now: new Date("2026-05-10T00:00:00Z"),
    });
    expect(board.total).toBe(1);
    expect(board.labels).toEqual([]);
  });

  it("counts the job of a closed PR as closed, within the dashboard's closed days", () => {
    const pr = { number: 7, url: "https://github.com/acme/app/pull/7" };
    const closed = [makeJob({ name: "lint", pr: { ...pr, closedAt: "2026-05-30T00:00:00Z" } })];
    const dashboard = {
      ...DASHBOARD,
      closedDays: 7,
      columns: [
        makeColumn({ id: "todo", name: "Todo", filter: "other" }),
        makeColumn({ id: "done", name: "Done", filter: "is:closed" }),
      ],
    };
    const at = (now: string, closedDays = 7) =>
      buildBoard(
        snapshot([], [...closed, ...jobs]),
        { ...dashboard, closedDays },
        { ...EVERYONE, now: new Date(now) },
      );
    const board = at("2026-06-01T00:00:00Z");
    expect(board.cells[cell("rest", "done")]?.map(numberOf)).toEqual(["lint"]);
    expect(board.cells[cell("rest", "todo")]?.map(numberOf)).toEqual(["test", "lint"]);
    expect(at("2026-07-01T00:00:00Z").total).toBe(2);
    expect(at("2026-06-01T00:00:00Z", 0).total).toBe(2);
  });

  it("lists a job no dashboard places as unmatched", () => {
    const issuesOnly = { ...DASHBOARD, filter: "-is:ci-job" };
    const unmatched = unmatchedItems(snapshot([], jobs), [issuesOnly], {
      ...EVERYONE,
      users: ["bob"],
    }).items;
    expect(unmatched.map(numberOf)).toEqual(["lint"]);
  });
});

describe("created age", () => {
  // Created 19, 10 and 2 days before `now`.
  const now = new Date("2026-01-20T00:00:00Z");
  const issues = [1, 10, 18].map((number) => makeIssue({ number }));
  const fresh = "created:<7d";

  it("puts each item in the column of its age, a CI job by when it failed", () => {
    const columns = [
      makeColumn({ id: "older", filter: "other" }),
      makeColumn({ id: "fortnight", filter: "created:<14d -created:<7d" }),
      makeColumn({ id: "week", filter: fresh }),
    ];
    const board = buildBoard(
      snapshot(issues, [makeJob({ name: "lint", failedAt: "2026-01-18T00:00:00Z" })]),
      { ...DASHBOARD, columns },
      { ...EVERYONE, now },
    );
    const inColumn = (id: string) => board.cells[cell("rest", id)]?.map(numberOf);
    expect(inColumn("older")).toEqual([1]);
    expect(inColumn("fortnight")).toEqual([10]);
    expect(inColumn("week")).toEqual([18, "lint"]);
  });

  it("holds in an inbox group, the unmatched filter and a dashboard's scope", () => {
    const groups = [{ id: "fresh", name: "Fresh", filter: fresh, collapsed: false }];
    const inbox = buildInbox(snapshot(issues), { ...INBOX, groups }, { ...EVERYONE, now });
    expect(grouped(inbox)).toEqual({ fresh: [18] });
    const unmatched = unmatchedItems(snapshot(issues), [], {
      ...EVERYONE,
      query: { filter: fresh },
      now,
    });
    expect(unmatched.items.map(numberOf)).toEqual([18]);
    const old = makeIssue({ number: 2, repo: "acme/old" });
    const repos = scopedRepos(snapshot([...issues, old]), { filter: fresh }, { ...EVERYONE, now });
    expect([...repos]).toEqual([REPO]);
  });
});
