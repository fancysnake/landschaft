# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog], and this project adheres to
[Semantic Versioning].

## [Unreleased]

### Added

- Filter term `created:` matches issues, PRs and failed CI jobs (by when they failed) by age:
  `created:<7d` for those created less than 7 days ago, `created:>2w` for those created 2 weeks
  ago or earlier. It works in every filter: dashboards, swimlanes, columns, inbox groups and the
  Unmatched tab.

### Changed

- GitLab: a merge request assigned to you counts as yours.
- A failed CI job card belongs to the assignees of the open PR from its branch, on GitHub and
  GitLab: `assignee:` and `user:` match them, the card shows their avatars, and the assignee
  filter shows their jobs. It hid every job before.
- GitHub: `author:` and `user:` match a failed CI job by the author of the open PR from its
  branch too, as on GitLab.
- An assignee's comment answers a review thread for `is:unanswered`, on GitHub and GitLab.
- A PR you are assigned to and review carries no `review` pill, on GitHub too.

### Fixed

- A blocker, parent or sub-issue added to an issue, removed from it or closed shows on the next
  sync. GitHub leaves the issue's update time alone on such a change, so the blocked state and
  the sub-issue progress stayed as they were until the daily full sync.
- The top bar no longer shows the old backend's remaining-requests count after a backend switch
  during a sync.

## [6.2.0] - 2026-12-04

### Added

- GitLab backend: set `backend` to `gitlab` in the config or in Settings to read merge requests
  from a self-managed instance, named by `GITLAB_URL` and read with `GITLAB_TOKEN`. Merge
  requests show as pull requests, and the failed jobs of each branch's newest pipeline as CI
  job cards; GitLab issues are not synced. A backend change drops what the old backend cached
  for each repository and syncs it in full.
- `reviewer:` picks the PRs a user was asked to review or has reviewed; `reviewer:@me` is yours.
- `is:approved` and `is:changes-requested` pick PRs by review outcome, and cards carry an
  `approved` or `changes` pill.
- A PR you review and did not open carries a `review` pill on its card.

### Changed

- The global `users` also take the PRs they review, so PRs waiting for your review appear
  on your dashboards.
- The repo chips stay on one line. When the line is too narrow they shrink together, and hover
  or keyboard focus opens a shrunk chip at its full width.
- The browser tab carries the docs favicon in place of the Astro logo.

### Fixed

- A tab the user returns to shows the repos switched on or off in another tab, in the chips and
  on the board. A switch in that tab no longer undoes the switch made in the other one.
- `has:pr` and the `PR open` pill hold for the open issues above an issue that an open PR
  closes also when a closed issue in that chain was never synced.

## [6.1.0] - 2026-11-24

### Added

- Issue and pull request cards show when the item last changed, as "updated 7 d ago".

## [6.0.0] - 2026-11-22

### Changed

- The background sync pauses after ten minutes without a request to the site or the API, and
  the next request resumes it. A dashboard open in a visible tab keeps the sync going.
- The repos switched off in the top bar are kept in the browser, not in the config. Each browser
  has its own list, and Settings no longer shows `hiddenRepos`. A config that still has the key
  loads; every repo is on once after the upgrade.

### Removed

- `POST /api/hidden-repos`.

### Fixed

- A sync request that names a repo while it syncs no longer syncs that repo a second time. A
  full sync request made while a repo syncs incrementally still syncs it in full afterwards.
- A sync status that arrives after a newer one no longer replaces it, so the sync button of a
  repo that still syncs stays disabled. The sync status carries `seq`, which orders the statuses
  of one server.

## [5.4.0] - 2026-11-17

### Changed

- `has:pr` matches every open parent issue above an issue an open PR closes, even when that
  issue is closed. Parent cards show the `PR open` pill.
- The daily full sync fetches only the items closed since the repo's last sync. The whole
  `closedDays` window is fetched on a repo's first sync, by the full resync button, and on the
  next sync after the window grows. Saving a longer `closedDays` starts no full sync.

### Fixed

- The sync indicator stops when the server restarts during a sync, and reports the sync as
  interrupted. The sync status carries `boot`, an id the server picks at start.
- The Label, Type and CI job selects show a URL filter whose case differs from the option's, as
  in `?type=bug`.

## [5.3.0] - 2026-11-11

### Added

- A filter field in settings grows to show its whole expression, with the completions for the
  last term as buttons under it.
- The Settings link on a dashboard opens settings on that dashboard.
- `POST /api/sync` takes `"stale": true`, which leaves out the repos synced within the last
  minute. Every page load starts that sync.

### Changed

- Repos switched off sync like those switched on: the background sync no longer puts them last,
  and Refresh and full resync cover every repo.
- landschaft describes itself as a structured inbox for GitHub work, in the docs, the CLI help
  and the package metadata. Config, API and code keep `board` and `inbox` as the two layouts.
- The docs page "How the board works" is "Reference", at `/reference/`, and `/board/` is gone.
  A page, "A working setup", walks through the three dashboards of the example config.
- The example config is an action inbox, a planning board and a parking board. It states its
  config version, so loading it no longer adds a "Failed CI" lane to its boards.

### Fixed

- `has:pr` holds for a failed CI job whose PR closed unmerged. The job is `is:closed`, greyed
  with a `closed` pill, and stays for the dashboard's `closedDays`.

## [5.2.0] - 2026-11-07

### Changed

- A repo chip's name switches the repo on or off, with sync on its left edge and show-only on its
  right, revealed on hover or keyboard focus.
- The sync dots are violet while a repo syncs or waits its turn.

## [5.1.0] - 2026-11-05

### Added

- A swimlane can be `fluid`: adjacent fluid lanes share one row, a single list per column in lane
  order, each item once, and the column header counts the blocked issues they hide.
- A folded lane marks the columns with the lowest count, and `unranked` leaves a column out.

### Changed

- Board and inbox cards are rows of one list with the title first, and swimlane names sit above
  their row instead of in a column of their own.

## [5.0.0] - 2026-11-05

### Added

- Repo chips show each repo's sync age (red, with the error on hover, after a failed sync), sync
  that repo alone, and show it as the only repo. `POST /api/sync` takes `repos` to queue just
  those, and `/api/version` lists waiting repos in `queued` and each repo's last sync and error
  in `repos`.
- Swimlanes fold from their header to one count per column, and `collapsed` starts a lane folded.

### Changed

- Background syncs arrive one repo at a time, spread over `refreshMinutes` by the number of
  repos: the stalest repo that is on, then the stalest that is off. A failed repo is retried
  after `refreshMinutes`. The top-bar dot stays red while any configured repo's last sync failed.
- Refresh and full resync sync only the repos that are on, and are disabled when none is.
- An open sub-issue counts as blocked while its parent is open, so `is:blocked` and
  `hideBlocked` take it and `is:blocking` takes the parent.
- Repo chips save which repos are off in the config as `hiddenRepos`, shared by every browser;
  the choice a browser kept before is dropped. `POST /api/hidden-repos` sets it, and
  `PUT /api/config` leaves it as it is.

### Removed

- Epics: the epic strip, starring, the epic filter (`epic` in the query string),
  `POST /api/dashboards/:id/starred-epics` and the dashboard's `epicLabel`, which a config
  may still carry but no longer uses. An `epic` label is a label like any other. Stars kept in
  the database are dropped.
- The `hide` query parameter of the board, inbox and unmatched endpoints.
- `repo` in the `POST /api/sync` body, refused with `400` like any unknown key; send
  `repos: ["owner/repo"]`, which answers `202` at once rather than a result: follow the run on
  `/api/version`.

### Fixed

- A config upgrade keeps a quoted filter value holding `is:has-pr` intact, so the config loads.

## [4.4.0] - 2026-10-29

### Added

- Cards show GitHub's issue type as a pill, and the filter bar picks a type, kept in the URL as
  `type`.
- `is:draft` picks draft PRs, whose cards carry a `draft` pill.
- An epic tile counts the open PRs its filter keeps, drafts included, in a `PR` badge.
- `POST /api/sync` without `repo` answers with the `run` it joined; it ends once
  `GET /api/version` reports `runs` at least that high.

### Fixed

- The epic strip leaves out closed epics; a starred one keeps its star if reopened.
- The epic filter keeps blockers past the 20th, up to GitHub's cap of 50.
- A transient GitHub error on one branch keeps that branch's failed CI jobs.
- A sync-all started during another joins it, and `lastError` keeps every failure of the run.

## [4.3.0] - 2026-10-21

### Added

- Each dashboard in the Settings list moves with ↑ and ↓; the nav tabs follow that order.
- The nav refreshes its tabs after a config save or a sync, from `GET /api/nav`.

## [4.2.0] - 2026-10-19

### Added

- A dashboard keeps the issues and PRs closed within its `closedDays` (Settings: Closed items),
  greyed with a `closed` pill; `is:closed` picks them, and raising the longest `closedDays`
  starts a full sync.

## [4.1.0] - 2026-10-18

### Added

- A CI job carries its branch's open PR labels: its card shows them, and `label:` and the label
  filter match them.

## [4.0.0] - 2026-10-18

### Changed

- `has:pr` replaces `is:has-pr` for issues and CI jobs; loading a config rewrites its filters
  (config version 2), but a filter in a URL or an API call needs the new term.

### Fixed

- A failed scheduled or manually dispatched run on the default branch shows as a CI job card;
  GitHub's commit status leaves those runs out.
- Merging a branch removes its failed CI jobs.
- The Unmatched tab leaves out a board's epics, which sit in its epic strip.
- A dashboard whose only items are failed CI jobs stays undimmed in the top bar.

## [3.0.0] - 2026-10-18

### Added

- Failed CI jobs are board items: one card per job whose newest run on a branch of the global
  users failed, with filter terms `is:ci-job`, `job:` and `branch:`; `is:has-pr` picks the
  jobs whose branch has an open PR.
- An Unmatched tab in the top bar lists the open items no dashboard places in a cell or inbox
  group, a column each for issues, PRs and CI jobs, narrowed by a filter kept in `?filter=`;
  `GET /api/unmatched` serves it.
- The config has a `version`; loading upgrades an older config, and boards from before CI
  jobs get a top `Failed CI` swimlane (`is:ci-job`).
- A dashboard `type`, `board` or `inbox`, chosen in Settings; dashboards without one load as
  boards.
- Inbox dashboards list PRs, issues and failed CI jobs in groups, each item in the first group
  whose filter it matches; groups can start collapsed. `GET /api/dashboards/:id/inbox` serves
  them.

### Changed

- The UI is restyled in Source Sans 3 and JetBrains Mono, with white panels, a bar for each
  item's kind and a split top bar, at 125% scale.

### Removed

- The board's "N issues match no swimlane or column" warning and the `unplaced` count in the
  board API.

## [2.0.0] - 2026-10-16

### Added

- Settings suggest repos after `repo:` and users after `user:`, `author:` and `assignee:`.
- Dashboards with no items in the repos switched on are dimmed in the top bar.

### Changed

- Global `repos`, `users` and `refreshMinutes` replace the per-dashboard ones; each dashboard
  narrows them with an optional `filter`, such as `repo:acme/app user:@me`, that may not use
  `other`. Settings show the global fields above the dashboards. Old configs migrate on load.
- Repo chips sit in the top bar, list the global repos by name and switch each off on every
  board in this browser.
- The sync status and the Refresh and full resync buttons sit in the top bar on every page.
- `POST /api/sync` without `repo` syncs in the background and answers `202` with `{ status }`,
  without `results`; poll `GET /api/version` for progress.

### Removed

- The `repo=` board URL parameter; the top bar's repo chips choose the repos.

### Fixed

- A sync or a star keeps items from a switched-off repo off the board.
- A GitHub request gives up after 30 seconds instead of hanging page loads and sync.
- A failed epic star stays reported instead of vanishing on the reload.
- Clicking the Repositories, Users or Epic label title in settings no longer clicks the first
  control under it.

## [1.0.0] - 2026-10-09

### Added

- Swimlanes and columns pick items with a filter in GitHub search syntax (`label:a|b -is:pr`,
  `OR`, parens), with terms for blockers, parents, sub-issues, repos and people. Settings
  checks each filter as you type and suggests terms and label names.

### Changed

- An item shows in every swimlane and column whose filter it matches, not only the first lane
  and last column.
- An empty filter matches every item. The term `other` holds for items no swimlane above, or
  no column to the right, matched: `other` alone makes the bottom swimlane or the leftmost
  column a catch-all, and `other label:b` below a `label:a` lane takes the `b` items that lane
  did not.
- Labels, the epic label among them, match by name, ignoring case.
- `labels`, `match` and `kind` on swimlanes and columns become `filter`; old configs convert
  on load, a catch-all to `other` minus the entries `other` does not look at.

### Removed

- Drag and drop on the board, with `POST /api/move` and every GitHub label write. The board is
  read-only; the token needs read access only.

## [0.10.1] - 2026-10-05

### Fixed

- `is:ci:failed` flags a PR whenever its last commit shows GitHub's red ✗, failed optional checks
  included.

## [0.10.0] - 2026-10-05

### Added

- `is:has-pr` matches issues an open PR closes, with a `PR open` pill on their cards.

## [0.9.1] - 2026-10-04

### Fixed

- `is:ci:failed` counts every check until one reports as required.
- `is:ci:running` flags a PR while any of its checks runs.

## [0.9.0] - 2026-10-03

### Added

- The ☆ on an epic tile marks it as in active development; marked epics lead the strip with an
  amber accent, kept per dashboard in the local database.
- Repo chips get an `all` / `none` switch, and the last chip on can be switched off too.

### Changed

- `is:ci:failed` and `is:ci:running` count `codecov/*` checks even when they are optional.
- A dashboard's `users` (GitHub logins, `@me` for the token's account) choose whose issues and
  pull requests it shows, replacing `scope`; `scope` still loads, `mine` as `["@me"]` and `all`
  as `[]`.

## [0.8.0] - 2026-10-03

### Added

- PR cards show a pill for each status that holds: merge conflict, CI failed, CI running and
  unanswered review comments.

### Changed

- `is:ci-not-ok` splits into `is:ci:failed` (a required check failed) and `is:ci:running` (a
  required check has not finished); configs using `is:ci-not-ok` no longer load.

## [0.7.0] - 2026-10-02

### Added

- PR status labels `is:conflicting`, `is:ci-not-ok` (required checks only) and `is:unanswered`
  (unresolved review threads the author has not answered) match like labels; each sync
  refreshes them for every open PR.

### Changed

- The config rejects any `is:` label other than the PR status labels, and a GitHub label named
  like a status no longer matches it.

## [0.6.0] - 2026-10-02

### Added

- A column takes only issues or only pull requests with `"kind": "issue"` or `"pr"`.

### Changed

- A card carrying the labels of several columns sits in the last of them, not the first;
  swimlanes still take the first match.
- The settings editor sets a swimlane's or column's kind with an `is:issue` / `is:pr` chip in
  its label picker, replacing the select.

## [0.5.0] - 2026-09-29

### Added

- A swimlane takes only issues or only pull requests with `"kind": "issue"` or `"pr"`.
- Cards are tinted by type: blocked red, epic violet, pull request sky, issue green.

### Fixed

- `POST /api/move` refuses a drop an earlier swimlane or column would capture, instead of
  editing labels for a card that lands elsewhere.

## [0.4.0] - 2026-09-29

### Added

- Open pull requests appear on the board with a `PR` badge, and an epic's view includes those
  linked to it or its issues; upgrading forces a full resync to fetch them.

### Changed

- The repo filter is a row of chips that switch repos off independently; `repo` takes a
  comma-separated list.

## [0.3.0] - 2026-09-27

### Added

- `repo` filter on boards that span more than one repository.
- Epic tiles carry a link that opens the epic on GitHub.

## [0.2.0] - 2026-09-26

### Changed

- Selecting an epic also shows the issues it blocks and the issues blocking it, next to its
  sub-issues.

## [0.1.1] - 2026-09-26

### Added

- Documentation site at <https://landschaft.fancysnake.dev>: getting started, configuration,
  board rules, API and architecture, published from `main` by CI.

### Fixed

- `landschaft start` runs from a consumer directory: `landschaft build` writes a self-contained
  server into `./dist` next to `landschaft.config.json`, and `start` serves it from there.

## [0.1.0] - 2026-09-25

- Initial release.

<!-- Links -->

[keep a changelog]: https://keepachangelog.com/en/1.1.0/
[semantic versioning]: https://semver.org/spec/v2.0.0.html

<!-- Versions -->

[unreleased]: https://github.com/fancysnake/landschaft/compare/v6.2.0...HEAD
[6.2.0]: https://github.com/fancysnake/landschaft/compare/v6.1.0...v6.2.0
[6.1.0]: https://github.com/fancysnake/landschaft/compare/v6.0.0...v6.1.0
[6.0.0]: https://github.com/fancysnake/landschaft/compare/v5.4.0...v6.0.0
[5.4.0]: https://github.com/fancysnake/landschaft/compare/v5.3.0...v5.4.0
[5.3.0]: https://github.com/fancysnake/landschaft/compare/v5.2.0...v5.3.0
[5.2.0]: https://github.com/fancysnake/landschaft/compare/v5.1.0...v5.2.0
[5.1.0]: https://github.com/fancysnake/landschaft/compare/v5.0.0...v5.1.0
[5.0.0]: https://github.com/fancysnake/landschaft/compare/v4.4.0...v5.0.0
[4.4.0]: https://github.com/fancysnake/landschaft/compare/v4.3.0...v4.4.0
[4.3.0]: https://github.com/fancysnake/landschaft/compare/v4.2.0...v4.3.0
[4.2.0]: https://github.com/fancysnake/landschaft/compare/v4.1.0...v4.2.0
[4.1.0]: https://github.com/fancysnake/landschaft/compare/v4.0.0...v4.1.0
[4.0.0]: https://github.com/fancysnake/landschaft/compare/v3.0.0...v4.0.0
[3.0.0]: https://github.com/fancysnake/landschaft/compare/v2.0.0...v3.0.0
[2.0.0]: https://github.com/fancysnake/landschaft/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/fancysnake/landschaft/compare/v0.10.1...v1.0.0
[0.10.1]: https://github.com/fancysnake/landschaft/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/fancysnake/landschaft/compare/v0.9.1...v0.10.0
[0.9.1]: https://github.com/fancysnake/landschaft/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/fancysnake/landschaft/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/fancysnake/landschaft/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/fancysnake/landschaft/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/fancysnake/landschaft/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/fancysnake/landschaft/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/fancysnake/landschaft/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/fancysnake/landschaft/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/fancysnake/landschaft/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/fancysnake/landschaft/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/fancysnake/landschaft/releases/tag/v0.1.0
