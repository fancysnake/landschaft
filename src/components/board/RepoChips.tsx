import { useEffect, useRef, useState } from "react";

import type { SyncStatus } from "../../lib/pacts/sync";

import { repoShortName } from "../../lib/client/labels";
import {
  type RepoSyncView,
  repoSyncView,
  type SyncHealth,
  type SyncPhase,
} from "../../lib/client/syncView";
import { useNow } from "../../lib/client/useNow";
import { FOCUS, Icon, ROTATE } from "./icons";
import { SYNCING_DOT } from "./tone";

const RING = "ring-[1.5px] ring-inset";

/** A repo's phase, shown the same on or off and in a hue no health uses. */
const PHASE_DOT: Record<Exclude<SyncPhase, "idle">, string> = {
  syncing: SYNCING_DOT,
  queued: `${RING} ring-violet-500`,
};

/** A repo's health while it has no phase: filled when it is on, a ring when off. */
const HEALTH_DOT: Record<SyncHealth, { on: string; off: string }> = {
  failed: { on: "bg-red-500", off: `${RING} ring-red-500` },
  fresh: { on: "bg-emerald-500", off: `${RING} ring-emerald-500` },
  late: { on: "bg-amber-400", off: `${RING} ring-amber-400` },
  stale: { on: "bg-orange-600", off: `${RING} ring-orange-600` },
};

/**
 * A chip's edge button. Its space stays reserved while the row has room, so the chips do not shift
 * on hover; in a crowded row it gives way before the name does. A closed chip's edge takes no
 * pointer, so nobody presses a button they cannot see.
 */
const EDGE =
  "pointer-events-none grid h-5 w-5 min-w-0 shrink-[999] place-items-center overflow-hidden rounded-full opacity-0 transition-opacity duration-150 chip-open:pointer-events-auto chip-open:opacity-100 hover:bg-white hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-sky-600 disabled:text-neutral-300 disabled:hover:bg-transparent motion-reduce:transition-none";

/** A shrunk chip at its full width, laid over its neighbours, while hovered, focused by keyboard or opened by a tap. */
const OPEN = "chip-open:z-10 chip-open:w-max chip-open:shrink-0 chip-open:shadow-md";

interface ChipProps {
  repo: string;
  on: boolean;
  alone: boolean;
  opensLeft: boolean;
  view: RepoSyncView;
  onToggle(): void;
  onSync(): void;
  onOnly(): void;
}

function RepoChip({ repo, on, alone, opensLeft, view, onToggle, onSync, onOnly }: ChipProps) {
  const [opened, setOpened] = useState(false);
  const slot = useRef<HTMLDivElement>(null);
  const dot =
    view.phase === "idle" ? HEALTH_DOT[view.health][on ? "on" : "off"] : PHASE_DOT[view.phase];

  useEffect(() => {
    if (!opened) return;
    const close = (event: Event) => {
      if (!(event.target instanceof Node && slot.current?.contains(event.target))) {
        setOpened(false);
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
    };
  }, [opened]);

  return (
    // The slot shrinks with the row; an open chip overflows it toward the middle of the row.
    <div
      ref={slot}
      data-open={opened || undefined}
      className={`group flex h-5.5 min-w-0 ${opensLeft ? "justify-end" : "justify-start"}`}
    >
      <div
        // Where nothing hovers, the first tap opens the chip and does nothing else. A click from
        // the keyboard has no `detail` and passes: focus has opened the chip already.
        onClickCapture={(event) => {
          if (opened || event.detail === 0 || !matchMedia("(hover: none)").matches) return;
          event.stopPropagation();
          setOpened(true);
        }}
        className={`relative flex h-full w-full min-w-0 items-center rounded-full border text-xs ${OPEN} ${
          on
            ? "border-neutral-300 bg-neutral-100 text-neutral-900"
            : "border-neutral-200 bg-white text-neutral-400"
        }`}
      >
        <button
          type="button"
          disabled={view.phase !== "idle"}
          aria-label={view.label}
          title={view.label}
          onClick={onSync}
          className={`${EDGE} ${view.health === "failed" ? "text-red-700" : "text-neutral-700"}`}
        >
          <Icon>{ROTATE}</Icon>
        </button>
        <button
          type="button"
          aria-pressed={on}
          aria-label={repo}
          title={on ? `Hide ${repo}` : `Show ${repo}`}
          onClick={onToggle}
          className="flex h-full min-w-0 items-center gap-1.5 rounded-full pl-1 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-sky-600"
        >
          <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${dot}`} />
          {/* The fade sits in the padding, so it reaches the name only when the name is clipped. */}
          <span className="overflow-hidden mask-r-from-[calc(100%-0.5rem)] pr-2 whitespace-nowrap">
            {repoShortName(repo)}
          </span>
        </button>
        <button
          type="button"
          aria-pressed={alone}
          aria-label={`Show only ${repo}`}
          title={alone ? "Show the repos from before" : `Show only ${repo}`}
          onClick={onOnly}
          className={`${EDGE} ${alone ? "bg-white text-sky-700" : "text-neutral-700"}`}
        >
          <Icon>{FOCUS}</Icon>
        </button>
      </div>
    </div>
  );
}

interface Props {
  repos: string[];
  shown: string[];
  status: SyncStatus | null;
  refreshMinutes: number;
  onChange(shown: string[]): void;
  onSync(repo: string): void;
}

/**
 * A chip per repo on one line, its dot showing the sync state; the chips shrink together when the
 * line is too narrow. The name switches it on or off; hover or keyboard focus opens a shrunk chip
 * and reveals the edges: sync it on the left, show it alone on the right (pressed again, the repos
 * from before come back). A touch screen opens a chip on the first tap and closes it on a tap or
 * a focus move outside it. Ends with the count of repos on and off, then a switch that turns them
 * all on, or all off once they are all on.
 */
export function RepoChips({ repos, shown, status, refreshMinutes, onChange, onSync }: Props) {
  const now = useNow();
  const [beforeOnly, setBeforeOnly] = useState<string[]>([]);
  const onCount = repos.filter((repo) => shown.includes(repo)).length;
  const offCount = repos.length - onCount;
  const allOn = offCount === 0;
  const sorted = repos.toSorted((a, b) => repoShortName(a).localeCompare(repoShortName(b)));
  const isAlone = (repo: string) => shown.length === 1 && shown[0] === repo;

  function toggleOnly(repo: string) {
    if (isAlone(repo)) {
      setBeforeOnly([]);
      return onChange(beforeOnly.length > 0 ? beforeOnly : repos);
    }
    setBeforeOnly(shown);
    onChange([repo]);
  }

  return (
    <div role="group" aria-label="Repositories" className="flex items-center gap-1">
      {sorted.map((repo, index) => {
        const on = shown.includes(repo);
        return (
          <RepoChip
            key={repo}
            repo={repo}
            on={on}
            alone={isAlone(repo)}
            opensLeft={index >= sorted.length / 2}
            view={repoSyncView(repo, status, refreshMinutes, now)}
            onToggle={() => onChange(on ? shown.filter((r) => r !== repo) : [...shown, repo])}
            onSync={() => onSync(repo)}
            onOnly={() => toggleOnly(repo)}
          />
        );
      })}
      <span
        title={`${onCount} shown, ${offCount} hidden`}
        className="shrink-0 pl-1 text-xs text-neutral-500 tabular-nums"
      >
        <span aria-hidden>
          {onCount}/{offCount}
        </span>
        <span className="sr-only">
          {onCount} shown, {offCount} hidden
        </span>
      </span>
      <button
        type="button"
        onClick={() => onChange(allOn ? [] : repos)}
        className="shrink-0 rounded-full px-2 text-xs font-medium text-neutral-500 hover:text-neutral-900"
      >
        {allOn ? "none" : "all"}
      </button>
    </div>
  );
}
