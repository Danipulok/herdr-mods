# Contributing

## Trying a change

```sh
just deploy          # loads each mod with herdr-app check, then copies them into Herdr
```

Herdr picks the copied mods up at once. A view that throws shows an error banner, and the mods log it to `~/.local/state/herdr-mods/notifications.jsonl` (`kind: "render-error"`, with the stack).

## Checks

| Command | Needs | What it does |
|---|---|---|
| `just lint` | Herdr | Loads every mod once with `herdr-app check`, the one check that runs a mod. `just deploy` runs it first. |
| `just check` | Node.js | Checks the mods without Herdr, as CI does (below). |
| `just docs-build` | uv | Builds the docs site, failing on any warning. |
| `just ci` | Node.js, uv | `just check` and `just docs-build`: what CI runs on a pull request. |

`just check` (`scripts/check.mjs`) fails when:

- a JSON file does not parse, or a mod file does not parse as an ES module;
- an import names something its module does not export: another file of the mod, or Herdr's `herdr`, `gpui-kit`, `gpui-base` and the rest, as listed in `scripts/herdr-api.json`;
- a `.role("…")` is not one of Herdr's accessibility roles (an unknown one throws when the element renders);
- a `mods/<mod>/….svg` or `.mp3` a mod names is missing;
- a mod lacks `mod.json` or `main.js`, or holds a file `just deploy` would not copy (only `.js`, `.svg`, `.mp3` and `mod.json`, no subfolders);
- the copies of `handoff.js` differ;
- `VERSION` in `mods/folders/version.js` is not the version in `.release-please-manifest.json`.

`scripts/herdr-api.json` is what Herdr exports to mods and its roles, read from the `herdr.d.ts` and `gpui-kit.d.ts` Herdr writes into its app folder. After upgrading Herdr, `just api` rewrites it; commit it with the change that uses the new API. A local `just check` notes when the installed Herdr is newer than the file.

## CI

On every pull request:

- **Mod checks** (`ci.yml`): `just check`. Each problem shows on its line in the pull request's diff, and the run's summary lists the checks.
- **Docs build** (`ci.yml`): `just docs-build`, so a page that would break the site fails here and not after the merge.
- **Conventional commits** (`commits.yml`): the title and every commit. The run's summary says what each would release.

On `main`, `ci.yml` runs the mod checks again, `docs.yml` publishes the site and `release.yml` keeps the release pull request up to date. Dependabot bumps the pinned actions once a month, in one pull request.

## Commits and releases

[release-please](https://github.com/googleapis/release-please) cuts the releases from the commits on `main`, so each commit, and a pull request's title, is a [conventional commit](https://www.conventionalcommits.org): `type(scope): summary`, the scope a mod (`folders`, `agent-list`, `toast-filter`) or `readme`, `site`, `ci`.

| Type | Release | Changelog |
|---|---|---|
| `feat` | minor | Features |
| `fix` | patch | Bug Fixes |
| `perf`, `revert` | patch | Performance Improvements, Reverts |
| `type!:` or a `BREAKING CHANGE:` footer | major | ⚠ BREAKING CHANGES |
| `docs`, `chore`, `refactor`, `test`, `build`, `ci`, `style` | none | left out |

Merging the release pull request tags the release, and the folders mod's update check offers it to everyone.

## Branch protection

For the checks to hold a merge back, the repository's settings need a rule on `main` (Settings → Rules → Rulesets) that requires the status checks **Mod checks**, **Docs build** and **Conventional commits** to pass. The maintainer can still bypass it.
