import { describe, expect, it } from "vitest";

import {
  askedLabels,
  type FilterContext,
  type FilterItem,
  filterError,
  matchesFilter,
  type Offer,
  parseFilter,
  printFilter,
  quoteValue,
  suggestFilter,
  usesOther,
} from "./filter";

const item = (extra: Partial<FilterItem> = {}): FilterItem => ({
  kind: "issue",
  state: "OPEN",
  repo: "acme/app",
  authors: [],
  assignees: [],
  reviewers: [],
  labels: [],
  statuses: [],
  hasPr: false,
  parent: null,
  subIssues: { total: 0 },
  blocked: false,
  blocking: false,
  name: null,
  branch: null,
  issueType: null,
  createdAt: null,
  ...extra,
});
const NOW = Date.parse("2026-05-10T00:00:00Z");
/** An item created `days` before `NOW`. */
const aged = (days: number) => item({ createdAt: new Date(NOW - days * 86_400_000).toISOString() });
const labels = (...names: string[]) => item({ labels: names.map((name) => ({ name })) });
const fits = (filter: string, target: FilterItem, ctx: Partial<FilterContext> = {}) =>
  matchesFilter(parseFilter(filter), target, { now: NOW, ...ctx });

describe("parseFilter", () => {
  it("reads an empty filter as null", () => {
    expect(parseFilter("")).toBeNull();
    expect(parseFilter("   ")).toBeNull();
  });

  it("reads values the key no longer takes only when told not to check", () => {
    expect(() => parseFilter("is:has-pr")).toThrow(/is not valid/);
    expect(printFilter(parseFilter("is:has-pr", { check: false }))).toBe("is:has-pr");
  });

  it("binds - tightest, then AND, then OR", () => {
    expect(parseFilter("label:a -label:b OR label:c")).toEqual({
      type: "or",
      nodes: [
        {
          type: "and",
          nodes: [
            { type: "term", key: "label", values: ["a"] },
            { type: "not", node: { type: "term", key: "label", values: ["b"] } },
          ],
        },
        { type: "term", key: "label", values: ["c"] },
      ],
    });
    expect(parseFilter("label:a AND label:b")).toEqual(parseFilter("label:a label:b"));
  });

  it("reads parens, alternatives, quotes and escapes", () => {
    expect(parseFilter('-(is:pr label:a|"b c")')).toEqual({
      type: "not",
      node: {
        type: "and",
        nodes: [
          { type: "term", key: "is", values: ["pr"] },
          { type: "term", key: "label", values: ["a", "b c"] },
        ],
      },
    });
    expect(parseFilter(String.raw`label:"say \"hi\""`)).toEqual({
      type: "term",
      key: "label",
      values: ['say "hi"'],
    });
    expect(parseFilter("label:prio:high")).toEqual({
      type: "term",
      key: "label",
      values: ["prio:high"],
    });
  });

  it("takes AND and OR only in uppercase", () => {
    expect(filterError("label:a or label:b")).toMatch(/expected key:value, got "or"/);
    expect(filterError("label:or")).toBeNull();
  });

  it("explains what is wrong and where", () => {
    expect(filterError("bug")).toMatch(/expected key:value, got "bug" \(at 1\)/);
    expect(filterError("foo:x")).toMatch(/unknown key "foo"/);
    expect(filterError("is:conflict")).toMatch(/is:conflict is not valid; expected issue, pr/);
    expect(filterError("label:a (label:b")).toMatch(/unclosed paren \(at 9\)/);
    expect(filterError('label:"a')).toMatch(/unclosed quote/);
    expect(filterError("label:a)")).toMatch(/unexpected "\)"/);
    expect(filterError("label:a OR")).toMatch(/expected a term/);
    expect(filterError("label:a|")).toMatch(/expected a value/);
    expect(filterError("repo:app")).toMatch(/owner\/repo/);
    expect(filterError("parent-issue:acme/app")).toMatch(/owner\/repo#number/);
    expect(filterError("author:@ann")).toMatch(/a login or @me/);
    expect(filterError("has:children")).toMatch(/expected pr, parent-issue, sub-issues/);
  });

  it("rejects keys and values inherited from Object", () => {
    expect(filterError("constructor:x")).toMatch(/unknown key "constructor"/);
    expect(filterError("toString:x")).toMatch(/unknown key "toString"/);
    expect(filterError("is:constructor")).toMatch(/is:constructor is not valid/);
  });
});

describe("matchesFilter", () => {
  it("matches the age since creation against a bound in days or weeks", () => {
    expect(fits("created:<7d", aged(3))).toBe(true);
    expect(fits("created:<7d", aged(7))).toBe(false);
    expect(fits("created:>7d", aged(7))).toBe(true);
    expect(fits("created:>7d", aged(3))).toBe(false);
    expect(fits("created:<2W", aged(13))).toBe(true);
    expect(fits("created:<2w", aged(14))).toBe(false);
    expect(fits("created:<7d|>30d", aged(40))).toBe(true);
    expect(fits("created:<7d|>30d", aged(10))).toBe(false);
  });

  it("matches no age on an item without a creation time", () => {
    expect(fits("created:<7d", item())).toBe(false);
    expect(fits("created:>7d", item())).toBe(false);
  });

  it("rejects an age without a bound, a number or a known unit", () => {
    for (const value of ["7d", "<7", "<7m", "<d", "<=7d", "<1.5d"])
      expect(filterError(`created:${value}`)).toMatch(/expected an age such as <7d or >2w/);
    expect(filterError("created:<7d created:>2w")).toBeNull();
  });

  it("matches labels by name, whatever the case", () => {
    expect(fits("label:Bug", labels("bug"))).toBe(true);
    expect(fits("label:a|b", labels("B"))).toBe(true);
    expect(fits("label:a label:b", labels("a"))).toBe(false);
    expect(fits("-label:a", labels("b"))).toBe(true);
    expect(fits('label:"needs review"', labels("Needs Review"))).toBe(true);
  });

  it("matches kinds, statuses and blockers", () => {
    const pr = item({ kind: "pr", statuses: ["is:ci:failed"] });
    expect(fits("is:pr", pr)).toBe(true);
    expect(fits("is:issue", pr)).toBe(false);
    expect(fits("is:CI:failed", pr)).toBe(true);
    expect(fits("is:conflicting", pr)).toBe(false);
    expect(fits("is:draft", pr)).toBe(false);
    expect(fits("is:draft", item({ kind: "pr", statuses: ["is:draft"] }))).toBe(true);
    expect(fits("has:pr", item({ hasPr: true }))).toBe(true);
    expect(filterError("is:has-pr")).toMatch(/is:has-pr is not valid/);
    expect(fits("is:blocked", item({ blocked: true }))).toBe(true);
    expect(fits("is:blocking", item({ blocking: true }))).toBe(true);
    expect(fits("is:blocked|blocking", item())).toBe(false);
    expect(fits("is:closed", item({ state: "CLOSED" }))).toBe(true);
    expect(fits("is:closed", item())).toBe(false);
    expect(fits("-is:closed", item())).toBe(true);
  });

  it("matches parents and sub-issues", () => {
    const child = item({ parent: { repo: "acme/app", number: 12 } });
    expect(fits("has:parent-issue", child)).toBe(true);
    expect(fits("has:parent-issue", item())).toBe(false);
    expect(fits("parent-issue:Acme/App#12", child)).toBe(true);
    expect(fits("parent-issue:acme/app#1", child)).toBe(false);
    expect(fits("has:Sub-Issues", item({ subIssues: { total: 2 } }))).toBe(true);
    expect(fits("has:sub-issues", child)).toBe(false);
  });

  it("matches repos and people, with @me as the viewer", () => {
    const ann = item({ authors: ["Ann"], assignees: [{ login: "bob" }] });
    expect(fits("repo:ACME/app", ann)).toBe(true);
    expect(fits("author:ann", ann)).toBe(true);
    expect(fits("assignee:ann", ann)).toBe(false);
    expect(fits("user:bob", ann)).toBe(true);
    expect(fits("user:@me", ann, { viewer: "bob" })).toBe(true);
    expect(fits("user:@me", ann)).toBe(false);
    const reviewed = item({ reviewers: ["Cy.Lee"] });
    expect(fits("reviewer:cy.lee", reviewed)).toBe(true);
    expect(fits("reviewer:@me", reviewed, { viewer: "cy.lee" })).toBe(true);
    expect(fits("reviewer:@me", ann, { viewer: "bob" })).toBe(false);
    expect(fits("user:cy.lee", reviewed)).toBe(false);
    expect(fits("repo:group/sub/project", item({ repo: "group/sub/project" }))).toBe(true);
    expect(fits("is:approved", item({ statuses: ["is:approved"] }))).toBe(true);
    expect(fits("is:changes-requested", item({ statuses: ["is:approved"] }))).toBe(false);
    expect(fits("author:renovate[bot]", item({ authors: ["renovate"] }))).toBe(true);
  });

  it("matches CI jobs by kind, name, branch and PR", () => {
    const job = item({
      kind: "ci-job",
      name: "Unit tests",
      branch: "feat/x",
      hasPr: true,
    });
    expect(fits("is:ci-job", job)).toBe(true);
    expect(fits("is:ci-job", item())).toBe(false);
    expect(fits('job:"unit tests"|lint', job)).toBe(true);
    expect(fits("job:lint", job)).toBe(false);
    expect(fits("branch:FEAT/x", job)).toBe(true);
    expect(fits("branch:main", item())).toBe(false);
    expect(fits("has:pr", job)).toBe(true);
    expect(fits("has:pr", item({ kind: "ci-job" }))).toBe(false);
    expect(fits("user:bob", item({ authors: ["ann", "bob"] }))).toBe(true);
  });

  it("combines with OR and parens", () => {
    const filter = "is:pr (label:a OR is:unanswered)";
    expect(fits(filter, item({ kind: "pr", statuses: ["is:unanswered"] }))).toBe(true);
    expect(fits(filter, item({ labels: [{ name: "a" }] }))).toBe(false);
  });

  it("reads a bare `other` as a term the context's `other` flag decides", () => {
    expect(parseFilter("other label:b")).toEqual({
      type: "and",
      nodes: [{ type: "other" }, { type: "term", key: "label", values: ["b"] }],
    });
    expect(fits("other label:b", labels("b"), { other: true })).toBe(true);
    expect(fits("other label:b", labels("b"))).toBe(false);
    expect(fits("-other", labels())).toBe(true);
    expect(filterError("others")).toMatch(/expected key:value/);
  });
});

describe("askedLabels", () => {
  it("lists labels outside a -, lower-cased", () => {
    expect(askedLabels(parseFilter("label:A|b (label:c OR -label:d) -(label:e)"))).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(askedLabels(null)).toEqual([]);
  });
});

const reprint = (text: string) => printFilter(parseFilter(text));

describe("printFilter", () => {
  it("writes text that parses back to the same tree, parens only where needed", () => {
    expect(reprint("((label:a OR label:b)) (is:pr)")).toBe("(label:a OR label:b) is:pr");
    expect(reprint("label:a OR (label:b label:c) OR (label:d OR label:e)")).toBe(
      "label:a OR label:b label:c OR label:d OR label:e",
    );
    expect(reprint('-(label:a label:b) -(-other) AND label:"x y"|z')).toBe(
      '-(label:a label:b) --other label:"x y"|z',
    );
    expect(reprint("")).toBe("");
    for (const text of ["-(label:a OR is:pr) label:b", 'label:"a\\"b" OR (other repo:a/b)']) {
      expect(parseFilter(reprint(text))).toEqual(parseFilter(text));
    }
  });
});

describe("quoteValue", () => {
  it("quotes only values the parser would split", () => {
    expect(quoteValue("prio:high")).toBe("prio:high");
    expect(quoteValue("needs review")).toBe('"needs review"');
    expect(quoteValue('a"b')).toBe(String.raw`"a\"b"`);
    expect(parseFilter(`label:${quoteValue('x (y) | "z"')}`)).toMatchObject({
      values: ['x (y) | "z"'],
    });
  });
});

const offer = (extra: Partial<Offer> = {}): Offer => ({
  labels: [],
  repos: [],
  users: [],
  ...extra,
});

/** The whole filter text each completion would leave. */
const texts = (text: string, extra: Offer) =>
  suggestFilter(text, extra).map((option) => option.text);

describe("suggestFilter", () => {
  it("completes keys, then the key's values", () => {
    expect(texts("", offer())).toContain("label:");
    expect(texts("oth", offer())).toEqual(["other"]);
    expect(texts("is:pr -la", offer())).toEqual(["is:pr -label:"]);
    expect(texts("label:", offer({ labels: ["bug", "needs review"] }))).toEqual([
      "label:bug",
      'label:"needs review"',
    ]);
    expect(texts("(label:x|B", offer({ labels: ["bug", "x"] }))).toEqual(["(label:x|bug"]);
    expect(texts("is:ci", offer())).toEqual(["is:ci-job", "is:ci:failed", "is:ci:running"]);
    expect(texts("constructor:", offer())).toEqual([]);
    expect(texts("has:", offer())).toEqual(["has:pr", "has:parent-issue", "has:sub-issues"]);
  });

  it("completes repos and users from the offer", () => {
    const repos = ["acme/app", "acme/lib"];
    expect(texts("repo:", offer())).toEqual([]);
    expect(texts("repo:acme/l", offer({ repos }))).toEqual(["repo:acme/lib"]);
    expect(texts("user:", offer({ users: ["ann", "@me"] }))).toEqual(["user:@me", "user:ann"]);
    expect(texts("author:a", offer({ users: ["ann"] }))).toEqual(["author:ann"]);
  });
});

describe("usesOther", () => {
  it("finds `other` at any depth", () => {
    expect(usesOther(parseFilter("label:a"))).toBe(false);
    expect(usesOther(parseFilter(""))).toBe(false);
    expect(usesOther(parseFilter("other"))).toBe(true);
    expect(usesOther(parseFilter("label:a (is:pr OR -other)"))).toBe(true);
  });

  it("labels each completion with the completed term", () => {
    expect(suggestFilter("is:pr -la", offer())).toEqual([
      { text: "is:pr -label:", label: "-label:" },
    ]);
    expect(suggestFilter("(label:x|B", offer({ labels: ["bug", "x"] }))).toEqual([
      { text: "(label:x|bug", label: "label:x|bug" },
    ]);
  });
});
