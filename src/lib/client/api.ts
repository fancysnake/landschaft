import type { BoardDashboard, Config, InboxDashboard } from "../pacts/config";
import type { Offer } from "../pacts/filter";
import type { LabelDef } from "../pacts/issues";
import type { SyncStatus } from "../pacts/sync";
import type { Board, Card, Filters, Inbox, NavData } from "../pacts/views";
import type { SyncRequest } from "../pacts/web";

import { HIDDEN_REPOS_COOKIE, hiddenReposCookie } from "../pacts/web";

/** Tells the islands on this page that the config was saved. */
export const CONFIG_SAVED = "landschaft:config-saved";

/** Tells the islands on this page that the repos switched off changed. */
export const REPOS_SWITCHED = "landschaft:repos-switched";

/** The cookie's value, as it stands now: the repos switched off, comma-separated. */
export function readHiddenCookie(): string {
  const prefix = `${HIDDEN_REPOS_COOKIE}=`;
  const pair = document.cookie.split("; ").find((entry) => entry.startsWith(prefix));
  return pair ? decodeURIComponent(pair.slice(prefix.length)) : "";
}

// The server render imports this module and has no `document`.
const inBrowser = typeof document !== "undefined";

/** The cookie's value as of the last `REPOS_SWITCHED`, or as the page loaded. */
let announced = inBrowser ? readHiddenCookie() : "";

function announceSwitch(): void {
  announced = readHiddenCookie();
  window.dispatchEvent(new Event(REPOS_SWITCHED));
}

/** Keeps `repos` as the ones switched off in this browser; every later request carries them. */
export function saveHidden(repos: string[]): void {
  // shortcut: a cookie holds about 4 KB and lasts 400 days after the last switch; move the list
  // into the view requests once someone switches off more repos than fit.
  document.cookie = hiddenReposCookie(repos);
  announceSwitch();
}

// Another tab can switch repos too; this one learns of it when the user returns.
if (inBrowser) {
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && readHiddenCookie() !== announced) announceSwitch();
  });
}

export interface BoardResponse {
  dashboard: BoardDashboard;
  board: Board;
  status: SyncStatus;
}

export interface InboxResponse {
  dashboard: InboxDashboard;
  inbox: Inbox;
  status: SyncStatus;
}

export interface UnmatchedResponse {
  items: Card[];
  /** Filter completions from every unmatched item, filtered out or not. */
  offer: Offer;
  status: SyncStatus;
}

/** A sync-all's answer, sent with `202` before any repo finishes. */
export interface SyncResponse {
  /** The run it joined, done once `status.runs` reaches it, lost once `status.boot` changes. */
  run: number;
  status: SyncStatus;
}

interface ErrorPayload {
  error: string;
  issues?: { path: (string | number)[]; message: string }[];
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

function describe(payload: ErrorPayload): string {
  if (!payload.issues?.length) return payload.error;
  return payload.issues
    .map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`)
    .join("; ");
}

async function request<T>(input: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(input, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && "error" in payload
        ? describe(payload as ErrorPayload)
        : `HTTP ${response.status}`;
    throw new ApiClientError(message, response.status);
  }
  return payload as T;
}

/** Sends a config change, then tells the islands it was saved. */
async function saveTo<T>(input: string, method: "PUT", body: unknown): Promise<T> {
  const saved = await request<T>(input, { method, body: JSON.stringify(body) });
  window.dispatchEvent(new Event(CONFIG_SAVED));
  return saved;
}

export function filtersToQuery(filters: Filters): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  return params.toString();
}

const viewUrl = (dashboardId: string, view: "board" | "inbox", filters: Filters) =>
  `/api/dashboards/${encodeURIComponent(dashboardId)}/${view}?${filtersToQuery(filters)}`;

export const api = {
  board: (dashboardId: string, filters: Filters) =>
    request<BoardResponse>(viewUrl(dashboardId, "board", filters)),
  inbox: (dashboardId: string, filters: Filters) =>
    request<InboxResponse>(viewUrl(dashboardId, "inbox", filters)),
  unmatched: (filter: string) =>
    request<UnmatchedResponse>(`/api/unmatched?${new URLSearchParams({ filter })}`),
  version: () => request<SyncStatus>("/api/version"),
  sync: (body: Partial<SyncRequest>) =>
    request<SyncResponse>("/api/sync", { method: "POST", body: JSON.stringify(body) }),
  config: () => request<Config>("/api/config"),
  saveConfig: (config: unknown) => saveTo<Config>("/api/config", "PUT", config),
  nav: () => request<NavData>("/api/nav"),
  labels: (repos: string[]) =>
    request<LabelDef[]>(`/api/labels?repos=${encodeURIComponent(repos.join(","))}`),
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
