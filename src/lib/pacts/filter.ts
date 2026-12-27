import type { IssueRef, IssueState, ItemKind } from "./issues";

import { PULL_STATUS_NAMES, type PullStatusLabel, statusValue } from "./status";

/**
 * Filter expressions for swimlanes and columns, in GitHub search syntax: `key:value` terms,
 * `a|b` for any of several values, a leading `-` to negate, side by side (or `AND`) for all,
 * `OR` for either, parens to group, quotes around values with spaces, parens, `|` or `"`.
 * `-` binds tightest, then AND, then OR. The bare term `other` holds for an item no swimlane
 * above, or no column to the right, matched.
 */
export type FilterNode =
  | { type: "term"; key: FilterKey; values: string[] }
  | { type: "other" }
  | { type: "not"; node: FilterNode }
  | { type: "and" | "or"; nodes: FilterNode[] };

/** A GitHub or GitLab login, or `@me`. */
export const LOGIN = /^(@me|[a-z\d_](?:[\w.-]*[a-z\d_])?(\[bot\])?)$/i;
/** `owner/repo`, or a GitLab project path, which nests: `group/sub/project`. */
export const REPO = /^[\w.-]+(\/[\w.-]+)+$/;
export const ISSUE_REF = /^[\w.-]+\/[\w.-]+#\d+$/;

/** A label name as every comparison sees it: labels match whatever their case. */
export const labelKey = (name: string) => name.toLowerCase();

export class FilterError extends Error {
  constructor(
    message: string,
    /** Offset into the filter text where the problem starts. */
    readonly at: number,
  ) {
    super(`${message} (at ${at + 1})`);
  }
}

const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);
/** Ends an unquoted value. */
const isBreak = (char: string | undefined) =>
  char === undefined || isSpace(char) || '()|"'.includes(char);

/**
 * The expression tree, or null for an empty filter (matches everything); throws `FilterError`.
 * `check: false` takes any value of a known key, for migrations reading values no longer valid.
 */
export function parseFilter(text: string, { check = true } = {}): FilterNode | null {
  let pos = 0;
  const skipSpace = () => {
    while (isSpace(text[pos])) pos += 1;
  };
  /** `AND` or `OR` standing alone at `pos`. */
  const keyword = (word: "AND" | "OR") =>
    text.startsWith(word, pos) && isBreak(text[pos + word.length]);

  const value = (): string => {
    if (text[pos] !== '"') {
      const start = pos;
      while (!isBreak(text[pos])) pos += 1;
      if (pos === start) throw new FilterError("expected a value", pos);
      return text.slice(start, pos);
    }
    const start = pos;
    pos += 1;
    let out = "";
    while (text[pos] !== '"') {
      if (pos >= text.length) throw new FilterError("unclosed quote", start);
      if (text[pos] === "\\" && pos + 1 < text.length) pos += 1;
      out += text[pos];
      pos += 1;
    }
    pos += 1;
    if (out === "") throw new FilterError("empty value", start);
    return out;
  };

  const term = (): FilterNode => {
    const start = pos;
    while (/[a-z-]/i.test(text[pos] ?? "")) pos += 1;
    const key = text.slice(start, pos);
    if (key === "other" && isBreak(text[pos])) return { type: "other" };
    if (text[pos] !== ":") {
      while (!isBreak(text[pos])) pos += 1;
      throw new FilterError(`expected key:value, got "${text.slice(start, pos)}"`, start);
    }
    if (!isFilterKey(key)) {
      throw new FilterError(
        `unknown key "${key}"; expected one of ${FILTER_KEYS.join(", ")}`,
        start,
      );
    }
    const spec: KeySpec = KEYS[key];
    pos += 1;
    const values: string[] = [];
    for (;;) {
      const at = pos;
      const raw = value();
      if (check && spec.check && !spec.check.test(raw)) {
        throw new FilterError(`${key}:${raw} is not valid; expected ${spec.check.expected}`, at);
      }
      values.push(raw);
      if (text[pos] !== "|") break;
      pos += 1;
    }
    return { type: "term", key, values };
  };

  const unary = (): FilterNode => {
    skipSpace();
    if (text[pos] === "-") {
      pos += 1;
      return { type: "not", node: unary() };
    }
    if (text[pos] === "(") {
      const start = pos;
      pos += 1;
      const node = or();
      skipSpace();
      if (text[pos] !== ")") throw new FilterError("unclosed paren", start);
      pos += 1;
      return node;
    }
    if (pos >= text.length || text[pos] === ")" || keyword("AND") || keyword("OR")) {
      throw new FilterError("expected a term", pos);
    }
    return term();
  };

  const and = (): FilterNode => {
    const nodes = [unary()];
    for (;;) {
      skipSpace();
      if (pos >= text.length || text[pos] === ")" || keyword("OR")) break;
      if (keyword("AND")) pos += 3;
      nodes.push(unary());
    }
    return nodes.length === 1 ? nodes[0]! : { type: "and", nodes };
  };

  const or = (): FilterNode => {
    const nodes = [and()];
    for (;;) {
      skipSpace();
      if (!keyword("OR")) break;
      pos += 2;
      nodes.push(and());
    }
    return nodes.length === 1 ? nodes[0]! : { type: "or", nodes };
  };

  skipSpace();
  if (pos >= text.length) return null;
  const node = or();
  skipSpace();
  if (pos < text.length) throw new FilterError(`unexpected "${text[pos]}"`, pos);
  return node;
}

/** The parse error message for `text`, or null when it parses. */
export function filterError(text: string): string | null {
  try {
    parseFilter(text);
    return null;
  } catch (error) {
    if (error instanceof FilterError) return error.message;
    throw error;
  }
}

/** `value` as it must be written in a filter: quoted when it holds a space, paren, `|` or `"`. */
export function quoteValue(value: string): string {
  return /[\s()|"\\]/.test(value) ? `"${value.replaceAll(/["\\]/g, "\\$&")}"` : value;
}

/**
 * `node` as filter text that parses back to an equivalent tree, in parens only where precedence
 * needs them.
 */
export function printFilter(node: FilterNode | null): string {
  if (!node) return "";
  if (node.type === "other") return "other";
  if (node.type === "term") return `${node.key}:${node.values.map(quoteValue).join("|")}`;
  const inner = (child: FilterNode, bare: boolean) =>
    bare ? printFilter(child) : `(${printFilter(child)})`;
  if (node.type === "not") {
    return `-${inner(node.node, node.node.type !== "and" && node.node.type !== "or")}`;
  }
  const parts = node.nodes.map((child) => inner(child, node.type === "or" || child.type !== "or"));
  return parts.join(node.type === "or" ? " OR " : " ");
}

/** Whether `node` uses the term `other` anywhere. */
export function usesOther(node: FilterNode | null): boolean {
  if (!node || node.type === "term") return false;
  if (node.type === "other") return true;
  if (node.type === "not") return usesOther(node.node);
  return node.nodes.some(usesOther);
}

/** Labels a filter asks for outside a `-`, as `labelKey`s. */
export function askedLabels(node: FilterNode | null): string[] {
  if (!node || node.type === "not" || node.type === "other") return [];
  if (node.type === "term") {
    return node.key === "label" ? node.values.map(labelKey) : [];
  }
  return node.nodes.flatMap(askedLabels);
}

/** What a filter tests an item on. */
export interface FilterItem {
  kind: ItemKind;
  /** A CI job's is always OPEN. */
  state: IssueState;
  repo: string;
  /** An issue's or PR's author; a CI job's commit authors (see `CiJob`). */
  authors: string[];
  assignees: { login: string }[];
  /** See `Issue.reviewers`; empty for a CI job. */
  reviewers: string[];
  labels: { name: string }[];
  statuses: PullStatusLabel[];
  /** An issue an open PR closes; a CI job with a PR (see `CiJob`). */
  hasPr: boolean;
  parent: IssueRef | null;
  subIssues: { total: number };
  /** Has an open blocker. */
  blocked: boolean;
  /** Blocks an open issue. */
  blocking: boolean;
  /** A CI job's name and branch; null otherwise. */
  name: string | null;
  branch: string | null;
  /** An issue's type; null for an untyped issue, a PR or a CI job. */
  issueType: string | null;
  /** When it was created; a CI job's failure time. */
  createdAt: string;
}

/** What every filter of one view tests besides the item. */
export interface ViewContext {
  /** Who `@me` stands for. */
  viewer: string | null;
  /** The time, in ms, that ages count back from. */
  now: number;
}

/** What a filter tests besides the item. */
export interface FilterContext extends ViewContext {
  /** No swimlane above, or no column to the right, matched. */
  other?: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** `login` is `value`, where `@me` stands for `viewer` and a `[bot]` suffix is dropped. */
function isLogin(value: string, login: string, viewer: string | null): boolean {
  const wanted = same(value, "@me") ? viewer : value.replace(/\[bot\]$/i, "");
  return wanted !== null && same(wanted, login);
}

/** What the filter input completes values from. */
export interface Offer {
  labels: string[];
  repos: string[];
  users: string[];
}

interface KeySpec {
  /** What every value must pass, and how to describe it; absent when any value goes. */
  check?: { test: (value: string) => boolean; expected: string };
  /** Values to complete after the key, given what is on offer. */
  suggest?: (offer: Offer) => readonly string[];
  /** Whether `item` has `value` for this key. */
  holds: (value: string, item: FilterItem, ctx: FilterContext) => boolean;
}

/** A key over a fixed set of values, in any case, each tested by its own predicate. */
function oneOf(tests: Record<string, (item: FilterItem) => boolean>): KeySpec {
  const values = Object.keys(tests);
  return {
    check: {
      test: (value) => Object.hasOwn(tests, value.toLowerCase()),
      expected: values.join(", "),
    },
    suggest: () => values,
    holds: (value, item) => tests[value.toLowerCase()]!(item),
  };
}

const matching = (pattern: RegExp, expected: string) => ({
  check: { test: (value: string) => pattern.test(value), expected },
});
const person = {
  ...matching(LOGIN, "a login or @me"),
  suggest: ({ users }: Offer) => [...new Set(["@me", ...users])],
};

/** Milliseconds in a day. */
export const DAY_MS = 24 * 60 * 60 * 1000;
const AGE = /^([<>])(\d+)([dw])$/i;

const KEYS = {
  label: {
    suggest: ({ labels }) => labels.map(quoteValue),
    holds: (value, item) => item.labels.some((label) => labelKey(label.name) === labelKey(value)),
  },
  is: oneOf({
    issue: (item) => item.kind === "issue",
    pr: (item) => item.kind === "pr",
    "ci-job": (item) => item.kind === "ci-job",
    ...Object.fromEntries(
      PULL_STATUS_NAMES.map((status) => [
        statusValue(status),
        (item: FilterItem) => item.statuses.includes(status),
      ]),
    ),
    blocked: (item) => item.blocked,
    blocking: (item) => item.blocking,
    closed: (item) => item.state === "CLOSED",
  }),
  has: oneOf({
    pr: (item) => item.hasPr,
    "parent-issue": (item) => item.parent !== null,
    "sub-issues": (item) => item.subIssues.total > 0,
  }),
  job: { holds: (value, item) => item.name !== null && same(item.name, value) },
  branch: { holds: (value, item) => item.branch !== null && same(item.branch, value) },
  "parent-issue": {
    ...matching(ISSUE_REF, "owner/repo#number"),
    holds: (value, item) =>
      item.parent !== null && same(`${item.parent.repo}#${item.parent.number}`, value),
  },
  repo: {
    ...matching(REPO, "owner/repo or a GitLab project path"),
    suggest: ({ repos }) => repos,
    holds: (value, item) => same(item.repo, value),
  },
  author: {
    ...person,
    holds: (value, item, { viewer }) => item.authors.some((login) => isLogin(value, login, viewer)),
  },
  assignee: {
    ...person,
    holds: (value, item, { viewer }) =>
      item.assignees.some(({ login }) => isLogin(value, login, viewer)),
  },
  reviewer: {
    ...person,
    holds: (value, item, { viewer }) =>
      item.reviewers.some((login) => isLogin(value, login, viewer)),
  },
  created: {
    ...matching(AGE, "an age such as <7d or >2w"),
    suggest: () => ["<7d", "<2w", ">30d"],
    /** `<7d`: created less than 7 days before `now`; `>7d`: 7 days or more. */
    holds: (value, item, { now }) => {
      const [, bound, count, unit] = AGE.exec(value)!;
      const limit = Number(count) * (unit!.toLowerCase() === "w" ? 7 : 1) * DAY_MS;
      const younger = now - Date.parse(item.createdAt) < limit;
      return younger === (bound === "<");
    },
  },
  user: {
    ...person,
    holds: (value, item, { viewer }) =>
      item.authors.some((login) => isLogin(value, login, viewer)) ||
      item.assignees.some(({ login }) => isLogin(value, login, viewer)),
  },
} satisfies Record<string, KeySpec>;
export type FilterKey = keyof typeof KEYS;
export const FILTER_KEYS = Object.keys(KEYS) as FilterKey[];

/** Whether `key` is a known key; inherited `Object` members are not. */
const isFilterKey = (key: string): key is FilterKey => Object.hasOwn(KEYS, key);

/** Whether `item` satisfies `node`; an empty filter takes everything. */
export function matchesFilter(
  node: FilterNode | null,
  item: FilterItem,
  ctx: FilterContext,
): boolean {
  if (!node) return true;
  switch (node.type) {
    case "term":
      return node.values.some((value) => KEYS[node.key].holds(value, item, ctx));
    case "other":
      return ctx.other ?? false;
    case "not":
      return !matchesFilter(node.node, item, ctx);
    case "and":
      return node.nodes.every((child) => matchesFilter(child, item, ctx));
    case "or":
      return node.nodes.some((child) => matchesFilter(child, item, ctx));
  }
}

/**
 * Completions for the last term of `text`: keys, then the key's values (from `offer` for
 * `label:`, `repo:` and the user keys), each as the whole filter text with that term completed
 * and as the completed term alone, its label.
 */
export function suggestFilter(text: string, offer: Offer): { text: string; label: string }[] {
  // ponytail: a term is what follows the last space or paren, so a half-typed quoted value
  // holding a space gets no suggestions.
  const term = /[^\s(]*$/.exec(text)![0];
  const start = text.length - term.length;
  const word = term.replace(/^-+/, "");
  const colon = word.indexOf(":");
  const key = colon < 0 ? null : word.slice(0, colon);
  const partial = key === null ? word : word.slice(Math.max(colon, word.lastIndexOf("|")) + 1);
  const head = text.slice(0, text.length - partial.length);
  const spec: KeySpec | undefined = key !== null && isFilterKey(key) ? KEYS[key] : undefined;
  const candidates =
    key === null
      ? [...FILTER_KEYS.map((name) => `${name}:`), "other"]
      : (spec?.suggest?.(offer) ?? []);
  return candidates
    .filter((option) => option !== partial && same(option.slice(0, partial.length), partial))
    .map((option) => ({ text: head + option, label: (head + option).slice(start) }));
}
