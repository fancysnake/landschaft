import type { ReactNode } from "react";

import type { Assignee, LabelRef } from "../../lib/pacts/issues";
import type { PullStatusLabel } from "../../lib/pacts/status";
import type { Card, CiJobCard, IssueItemCard } from "../../lib/pacts/views";

import { labelStyle, relativeTime, repoShortName } from "../../lib/client/labels";
import { useNow } from "../../lib/client/useNow";
import { ProgressBar } from "./ProgressBar";
import { TONE, type Tone } from "./tone";

const STATUS_PILLS: Record<PullStatusLabel, { text: string; title: string; tone: Tone }> = {
  "is:conflicting": { text: "conflict", title: "Merge conflict", tone: "red" },
  "is:ci:failed": { text: "CI ✗", title: "CI failed", tone: "red" },
  "is:ci:running": { text: "CI …", title: "CI running", tone: "amber" },
  "is:unanswered": { text: "comments", title: "Unanswered review comments", tone: "orange" },
  "is:draft": { text: "draft", title: "Draft pull request", tone: "neutral" },
  "is:approved": { text: "approved", title: "Approved by its reviewers", tone: "green" },
  "is:changes-requested": { text: "changes", title: "A reviewer requested changes", tone: "red" },
};

/** Inbox row with a coloured bar on the left for its kind; white unless `surface` tints it. */
const cardClass = (accent: string, surface = "bg-white") =>
  `border-l-[3px] px-3 py-2 text-sm ${surface} ${accent}`;

const closedCard = cardClass("border-l-neutral-400", "bg-neutral-50 opacity-70");

const metaRow = "mt-1 flex flex-wrap items-center gap-1.5 text-xs text-neutral-500";

const titleLink = "leading-snug font-medium text-neutral-900 hover:underline";

function Labels({ labels }: { labels: LabelRef[] }) {
  return labels.map((label) => (
    <span
      key={label.name}
      style={labelStyle(label.color)}
      className="rounded-full px-1.5 text-[0.6875rem] leading-4"
    >
      {label.name}
    </span>
  ));
}

/** "`verb` 3 min ago", ticking with the clock; the hover title is the exact time. */
function Age({ verb, at }: { verb: string; at: string }) {
  const now = useNow();
  return (
    <span className="tabular-nums" title={at}>
      {verb} {relativeTime(at, now)}
    </span>
  );
}

/** The time of a card with the avatars of its assignees, at the end of its row. */
function Trailer({ assignees, children }: { assignees: Assignee[]; children: ReactNode }) {
  return (
    <span className="ml-auto flex items-center gap-1.5">
      {children}
      {assignees.length > 0 && (
        <span className="flex -space-x-1.5">
          {assignees.map((assignee) => (
            <img
              key={assignee.login}
              src={assignee.avatarUrl}
              alt={assignee.login}
              title={assignee.login}
              className="h-5 w-5 rounded-full bg-neutral-200 ring-2 ring-white"
            />
          ))}
        </span>
      )}
    </span>
  );
}

function CiJobItem({ card, showRepo }: { card: CiJobCard; showRepo: boolean }) {
  return (
    <article className={card.state === "CLOSED" ? closedCard : cardClass("border-l-orange-500")}>
      <a href={card.url} target="_blank" rel="noreferrer" className={titleLink}>
        {card.workflow ? `${card.workflow} / ${card.name}` : card.name}
      </a>
      <div className={metaRow}>
        <span className={`pill ${TONE.red}`}>CI ✗</span>
        <span className="font-mono text-[0.6875rem]">
          {showRepo && `${repoShortName(card.repo)}:`}
          {card.branch}
        </span>
        {card.pr && (
          <a
            href={card.pr.url}
            target="_blank"
            rel="noreferrer"
            className={`pill ${TONE.sky} hover:underline`}
          >
            PR #{card.pr.number}
          </a>
        )}
        {card.state === "CLOSED" && <span className={`pill ${TONE.neutral}`}>closed</span>}
        <Labels labels={card.labels} />
        <Trailer assignees={card.assignees}>
          <Age verb="failed" at={card.failedAt} />
        </Trailer>
      </div>
    </article>
  );
}

/** `card` as its kind shows. */
export function CardView({ card, showRepo }: { card: Card; showRepo: boolean }) {
  return card.kind === "ci-job" ? (
    <CiJobItem card={card} showRepo={showRepo} />
  ) : (
    <IssueCard card={card} showRepo={showRepo} />
  );
}

/** `cards` stacked into one list, split by hairlines. */
export function CardList({
  cards,
  showRepo,
  className = "",
}: {
  cards: Card[];
  showRepo: boolean;
  className?: string;
}) {
  return (
    <ul className={`flex flex-col divide-y divide-neutral-200 ${className}`}>
      {cards.map((card) => (
        <li key={card.key}>
          <CardView card={card} showRepo={showRepo} />
        </li>
      ))}
    </ul>
  );
}

/** The card's classes: closed over blocked over PR or issue. */
function toneOf(card: IssueItemCard): string {
  if (card.state === "CLOSED") return closedCard;
  if (card.blocked) return cardClass("border-l-red-500", "bg-red-50");
  return cardClass(card.kind === "pr" ? "border-l-sky-500" : "border-l-emerald-500");
}

function IssueCard({ card, showRepo }: { card: IssueItemCard; showRepo: boolean }) {
  return (
    <article className={toneOf(card)}>
      <a href={card.url} target="_blank" rel="noreferrer" className={titleLink}>
        {card.title}
      </a>
      <div className={metaRow}>
        <span className="font-mono text-[0.6875rem]">
          {showRepo ? `${repoShortName(card.repo)}#` : "#"}
          {card.number}
        </span>
        {card.kind === "pr" && <span className={`pill ${TONE.sky}`}>PR</span>}
        {card.reviewing && (
          <span title="You review this pull request" className={`pill ${TONE.violet}`}>
            review
          </span>
        )}
        {card.issueType && <span className={`pill ${TONE.neutral}`}>{card.issueType}</span>}
        {card.state === "CLOSED" && <span className={`pill ${TONE.neutral}`}>closed</span>}
        {card.blocked && <span className={`pill ${TONE.red}`}>blocked</span>}
        {card.statuses.map((status) => (
          <span
            key={status}
            title={STATUS_PILLS[status].title}
            className={`pill ${TONE[STATUS_PILLS[status].tone]}`}
          >
            {STATUS_PILLS[status].text}
          </span>
        ))}
        {card.hasPr && (
          <span title="An open PR closes it" className={`pill ${TONE.sky}`}>
            PR open
          </span>
        )}
        <Labels labels={card.labels} />
        <Trailer assignees={card.assignees}>
          <Age verb="updated" at={card.updatedAt} />
        </Trailer>
      </div>
      {card.progress && (
        <div
          className="mt-2 flex items-center gap-2"
          title={`${card.progress.completed} of ${card.progress.total} sub-issues done`}
        >
          <ProgressBar percent={card.progress.percent} />
          <span className="text-[0.6875rem] text-neutral-500 tabular-nums">
            {card.progress.completed}/{card.progress.total}
          </span>
        </div>
      )}
    </article>
  );
}
