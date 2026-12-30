---
description: "How landschaft places GitHub items: inboxes, the filter language, sync passes, sub-issues, pull request status, closed items and failed CI jobs."
---

# Reference

--8<-- "README.md:dashboards"

## Inbox

An inbox dashboard lists its items instead of laying them out on a grid. Each group has a
filter in the language under [Rules](#rules); an item lands in the **first** group it matches,
so `other` (or an empty filter) in the last group catches the rest. An item no group takes is left out and shows
on the Unmatched page. PRs, issues and failed CI jobs render as on a board, in the dashboard's
sort.

Each group header shows its count and folds the group away on click; `collapsed` in the config
sets how a group starts on every page load.

## Rules

--8<-- "README.md:placement"

## Sync

Sync is sequential per repository, on purpose: GitHub's GraphQL rate limit is shared across
everything the token does. Two kinds of pass:

- **Incremental** — issues updated since the last run, every `refreshMinutes`. The background
  sync splits that interval by the number of repositories and syncs one at a time, the stalest
  first, whether switched on or off. A repository whose sync fails is retried after the interval
  too, or at once with Refresh. The background sync pauses after ten minutes without a request
  to the site or the API, and the next request resumes it; a dashboard open in a visible tab
  polls, so it keeps the sync going.
- **Full** — every open issue, plus the items closed since the last run, once a day, for
  repositories just added in settings, and on demand from the full resync button in the top bar.

Closed items are fetched for the longest `closedDays` of any dashboard. The whole window is
fetched on a repository's first sync, on its next sync after that longest `closedDays` grows, and
by the full resync button.

A repository's sync also fetches each issue that one of its open PRs closes, and each parent
above it, when the issue's repository is in `repos` and the cache lacks the issue: one closed
before that window. `has:pr` needs these to reach the open issues above them. They are fetched
once, and a closed one shows on no dashboard.

The top bar shows the sync status on every page, with the remaining rate-limit budget and the
Refresh and full resync buttons. Both sync every repository, switched on or off, and every page load
starts the same sync as Refresh, leaving out the repositories synced within the last minute. It polls `/api/version`, and an open dashboard reloads itself when a sync has landed.

## Sub-issues

An issue with sub-issues is a card like any other, with its sub-issue progress from GitHub. Each
open sub-issue counts as blocked while its parent is open: it gets the red `blocked` tint,
`is:blocked` matches it, and a swimlane with `hideBlocked` drops it. The parent is the card to
pick up, and `is:blocking` matches it. An `epic` label is a label like any other.

A parent or blocker in a repository outside `repos` is only seen through the state saved with
the issue it blocks. Once it closes, that issue stays blocked until its next full sync.

## Pull requests

Open pull requests are synced alongside issues and placed by the same filters. They carry a `PR` badge and a sky-blue tint (issues green, blocked red). Put `is:pr` (or `is:issue`) in a swimlane's or column's filter to split them.

`is:conflicting`, `is:ci:failed`, `is:ci:running`, `is:unanswered` and `is:draft` pick PRs by
merge conflicts, a failed check (GitHub's red ✗ on the last commit), any check still running,
review threads awaiting the author, or draft state; each sync refreshes them for every open PR.
`is:approved` and `is:changes-requested` pick PRs by review outcome, and `reviewer:@me` picks
the PRs you were asked to review or have reviewed.

A PR card shows a pill for each status that holds, whatever lane it is in: `conflict`, `CI ✗`,
`CI …`, `comments`, `draft`, `approved` or `changes`. A PR you review, and neither opened nor are
assigned to, carries a `review` pill, which tells it from your own in a shared lane.

`has:pr` picks issues that an open PR closes (GitHub's "linked pull requests"), whoever
opened the PR, as long as the PR is in one of the global repos; such an issue card shows a
`PR open` pill. It drops once the PR is merged or closed. Every parent issue above such an
issue matches too, up to the top one, so an issue with work under review stays out of a
`-has:pr` column. Those parent cards show the `PR open` pill too. A closed sub-issue whose PR
is still open counts for its parents.

## Closed items

A dashboard with `closedDays` above 0 keeps the issues and PRs closed (or merged) within that
many days, placed by the same filters. `is:closed` picks them, so a `Done` column with
`is:closed` gathers them and `-is:closed` keeps them out of a lane. Their cards are greyed
with a `closed` pill, without PR status pills. The failed CI job of a closed PR is closed with
it, from the day the PR closed. A closed issue or PR
never matches `has:pr`, `is:blocked` or `is:blocking`, and the unmatched view lists open
items only.

## Failed CI jobs

A job whose newest run on a branch failed shows as a card of its own: a GitHub Actions job, a
check run from another app, or a commit status. The card links to the run and names the
branch, when the job failed and the PR from the branch, if any: the open one, else a closed
one nobody pushed to the branch since. With a closed PR the job is a [closed item](#closed-items):
`is:closed` picks it, and `closedDays` decides how long it stays. A passing run on the
branch removes it, and so does merging the branch; an old failure stays however long the
branch sits untouched.

Every branch counts, but a dashboard shows its jobs only when the branch is one of the global
users': one of them authored a commit the branch has on top of the default branch, or, with
nothing on top, one of its last three commits. A branch with nothing but a bot's commit on
top of main stays off, unless a global user authored or is assigned to the open PR from
that branch: a job also shows for the author and the assignees of that PR. `author:` matches the commit authors and the PR's author, `assignee:`
matches the PR's assignees, and `user:` matches them all. The card shows the assignees'
avatars.

`is:ci-job` picks the jobs, `job:` and `branch:` match job and branch names (any case,
`a|b` for either), and `has:pr` holds when the job has that PR. A job carries
that PR's labels: the card shows them, and `label:` and the label filter match them. A catch-all
swimlane, column or inbox group takes jobs like any other item; `-is:ci-job` in a dashboard's
filter keeps them off it. The search box matches job and branch names, and the CI job filter
picks jobs by name and hides issues. The assignee filter keeps the jobs of that assignee; the
type filter hides jobs.

Each sync first reads the head commit status of every branch, then fetches jobs and commit
authors for the failing ones and the default branch alone. That status leaves out scheduled
and manually dispatched runs, so on the default branch the sync also reads the head commit's
check suites; on other branches such a run's failure stays out of every dashboard. It looks at the head
commit only, so a job that skipped it (a path filter, say) hides an older failure.

## Filters

With more than one global repository, or the only one switched off, chips in the top bar switch each on or off; `all` turns
every chip on and, once all are on, `none` turns them off. The choice is kept in
the browser, so it holds on every dashboard, in that browser only. A dashboard with no items in the repositories switched on is
dimmed in the top bar.

A chip's dot is filled when its repository is on and a ring when off. Its colour says how fresh
the last sync is, counted in refresh intervals: green within two, amber within six, orange after
that or never synced, red when the last sync failed (the error is in the arrow's tooltip). It is
a violet ring while the repository waits its turn and pulses violet while it syncs. Pressing a chip's name
switches the repository on or off. Hovering a chip or focusing it by keyboard shows a button on each edge: the arrow on the left syncs it alone (its tooltip says how long ago it
last synced), and the frame on the right switches every other repository off. On the one repository left the
frame is pressed; pressing it again switches back on the repositories that were on before the frame took them
off, and all of them when the frame has nothing to bring back: it brought them back already, or
the page was reloaded.

Text, assignee, label, type and sort live in the query string, so a filtered view is a
link you can bookmark or send. Empty values count as unset. Type is GitHub's issue type, shown
on each typed card; the type filter hides PRs and jobs.
