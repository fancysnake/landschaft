# landschaft

Documentation is at [landschaft.fancysnake.dev](https://landschaft.fancysnake.dev).

<!-- --8<-- [start:what] -->

A structured inbox for your GitHub work: issues, PRs and failed CI jobs from all your
repositories, sorted by your own filters into what to do next. _Landschaft_ is German for
"landscape": the point is to see the whole terrain of your work at once, without paying for
GitHub Projects.

<!-- --8<-- [end:what] -->

<!-- --8<-- [start:dashboards] -->

A dashboard is one view of that inbox. It spans one or more repositories and places their open
items by filters in GitHub search syntax, in one of two layouts:

- An **inbox** is a list of groups. Each item lands in the first group whose filter it matches,
  so the groups read as a queue of what to do.
- A **board** is a grid of swimlanes × columns, for sorting by two things at once, such as size
  and kind of work.

Items sort themselves from their labels, CI, review threads and linked PRs. Nothing moves by
hand, and labels are edited on GitHub. Everything runs on your machine against a local SQLite
cache that refreshes in the background.

<!-- --8<-- [end:dashboards] -->

<!-- --8<-- [start:built-with] -->

Built with [Astro](https://astro.build) (SSR, node adapter), [React](https://react.dev) islands,
[Tailwind](https://tailwindcss.com) and Node's built-in SQLite. Tooling:
[mise](https://mise.jdx.dev) for tasks and tool versions, [aube](https://aube.jdx.dev) as the
package manager.

<!-- --8<-- [end:built-with] -->

## Use as a package

The engine installs straight from GitHub; your dashboards live in a separate (private) repo
holding a `package.json`, a `landschaft.config.json` and a git-ignored `landschaft.db`:

<!-- --8<-- [start:package-json] -->

```json
{
  "name": "my-dashboards",
  "private": true,
  "type": "module",
  "scripts": { "dev": "landschaft dev", "build": "landschaft build", "start": "landschaft start" },
  "dependencies": { "landschaft": "github:fancysnake/landschaft#vX.Y.Z" }
}
```

Replace `vX.Y.Z` with a tag from the [tags page](https://github.com/fancysnake/landschaft/tags).

<!-- --8<-- [end:package-json] -->

```sh
aube install          # or npm install
aube run dev          # http://localhost:4321, reads ./landschaft.config.json
```

<!-- --8<-- [start:cli] -->

| Command            | What it does                                          |
| ------------------ | ----------------------------------------------------- |
| `landschaft dev`   | Dev server at http://localhost:4321 (default command) |
| `landschaft build` | Build the production server into `./dist`             |
| `landschaft start` | Serve the production build from `./dist`              |

<!-- --8<-- [end:cli] -->

Pin the tag and treat it as the version: `github:` refs are resolved once and frozen in the
lockfile, so a bare ref silently stays on whatever `main` was on install day. To upgrade, bump
the tag and re-install (`aube add landschaft@github:fancysnake/landschaft#vX.Y.Z`), then commit
the lockfile. Releases are the [tags](https://github.com/fancysnake/landschaft/tags).

## Run from source

Requirements:

- [mise](https://mise.jdx.dev) (installs node, aube, hk and pkl from `mise.toml`)
- `gh` logged in (`gh auth login`), or a `GITHUB_TOKEN` that can read the repositories
  (fine-grained: read access to contents, issues and pull requests; classic: `repo` scope for
  private repos)

```sh
mise install
mise run dev        # http://localhost:4321
```

For a production build: `mise run build` then `mise run preview`.

Open **Settings**, add repositories, then create a dashboard and define swimlanes and columns.
Saving triggers the first sync; once labels are cached the filter inputs suggest them, along with
repos after `repo:` and users after `user:`, `author:` and `assignee:`.

## How placement works

<!-- --8<-- [start:placement] -->

- Every dashboard starts from the open items in the **global repositories** that the
  **global users** created or are assigned to (no users: everyone's). A dashboard's own
  **filter** narrows that, e.g. `repo:acme/app user:@me`; `@me` is the account behind the
  token.
- Each swimlane and column has a **filter**. An item shows up in **every** swimlane and
  column whose filter it satisfies: with lanes `label:a` and `label:b`, an item carrying
  both appears in both. An empty filter matches everything.
- Filters follow GitHub search: `label:bug is:pr` needs both (`AND` works too),
  `label:a OR -label:b` either, `-` negates, parens group, `label:a|b|c` takes any of the
  values, and quotes hold spaces: `label:"needs review"`. `AND` and `OR` count only in
  uppercase. `-` binds tightest, then AND, then OR. Labels match by name, ignoring case.
- Terms:
  - `label:`, `repo:`, `author:`, `assignee:`, `user:` (author or assignee) and `reviewer:`
    (asked to review a PR, or reviewed it), where `@me` is the account behind the token.
  - `is:issue`, `is:pr`, `is:blocked` (has an open blocker or parent issue), `is:blocking` (blocks an open
    issue or is an open sub-issue's parent), `is:closed` (closed or merged; see the dashboard's `closedDays`).
  - `has:parent-issue`, `has:sub-issues`, `parent-issue:owner/repo#12`.
  - PR statuses: `is:conflicting` (merge conflicts), `is:ci:failed` (the last
    commit shows GitHub's red ✗), `is:ci:running` (a check has not finished),
    `is:unanswered` (an unresolved review thread whose last comment is not the PR author's or an
    assignee's)
    `is:draft` (a draft PR), `is:approved` (the reviewers approved) and
    `is:changes-requested` (a reviewer asked for changes).
    `is:pr is:conflicting|ci:failed|unanswered` gathers the PRs waiting on their author.
  - `has:pr` picks issues an open PR closes (GitHub's "linked pull requests"), whoever
    opened the PR, as long as the PR is in one of the global repos. It also picks every open
    parent issue above such an issue, up to the top, even when that issue is closed; parent
    cards show the `PR open` pill too. It also picks CI jobs whose branch an open PR comes
    from, or a closed one with no push since. That closed PR makes the job `is:closed`.
  - Failed CI jobs: `is:ci-job`, `job:` and `branch:`.
  - Age: `created:<7d` picks issues and PRs created less than 7 days ago, `created:>2w` those
    created 2 weeks ago or earlier. The number counts days (`d`) or weeks (`w`) of 24 hours
    back from now. The columns `created:>2w`, `created:>7d created:<2w` and `created:<7d`
    sort a board by age, each item in one column. A failed CI job has no creation time and
    matches neither bound.
- Labels a filter asks for (outside a `-`), the dashboard's included, are hidden on cards.
- The term **`other`** holds for issues no swimlane above, or no column to the right,
  matched, so order matters. Alone it makes the bottom swimlane or the leftmost column the
  catch-all; `other label:b` below a `label:a` lane takes the `b` issues the `a` lane did
  not. Issues that fit no lane or no column are left off the board.
- **Unmatched**, a tab in the top bar, lists the open items of the global users that no
  dashboard places in a cell or inbox group, in the repos switched on. An item a swimlane hides
  as blocked counts as placed, and so does an item that misses one board's
  grid but lands on another's. Issues, PRs and CI jobs get a column each; a filter, kept in `?filter=`, narrows
  them.
- **Hide blocked** (per swimlane) drops issues that have at least one open blocker
  (GitHub "blocked by" relationships) or an open parent issue.
- A swimlane is **solid** or **fluid**. A solid lane is a row of its own. Adjacent fluid lanes
  share one row: each column is a single list in lane order, with the sort applied inside each
  lane. An item in several of them shows once, in the first lane that shows it. The column header
  counts the blocked issues they hide.
- **Fold** a swimlane from its header to see one count per column instead of its cards. **Start
  collapsed** (per solid swimlane) folds it on every page load. A folded lane marks the columns with the
  lowest count; **leave out of lowest count** (per column) skips a column.
- Open **pull requests** are cards like issues.
- An issue or PR card shows when the item last changed, as "updated 7 d ago".
- Repo chips in the top bar switch each global repository on or off for every dashboard, kept in
  the browser; a dashboard with no items in the repos switched on is dimmed. Each chip shows its
  repo's sync age, syncs it alone, and can show it as the only repo.
- Filters (text, assignee, label, issue type, sort) live in the URL, so a view is a link.

<!-- --8<-- [end:placement] -->

## Data and API

Dashboards live in `./landschaft.config.json` and the issue cache in `./landschaft.db`; see
[Files and environment](https://landschaft.fancysnake.dev/configuration/#files-and-environment).
The local JSON endpoints are listed under [API](https://landschaft.fancysnake.dev/api/).

## Development

Everything else is in the [docs](https://landschaft.fancysnake.dev) (MkDocs sources in
[`docs/`](docs); `mise run site:dev` to preview them, `mise run site:build` to build them).

`mise tasks` lists everything. `mise run fullcheck` is the gate before a commit and in CI
(`hk` lint, `astro check`, vitest, build). `hk` installs a pre-commit hook that formats and lints staged
files.
