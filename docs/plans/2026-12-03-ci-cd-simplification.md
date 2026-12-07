# CI/CD simplification and Release promotion

## Purpose

Make daily feedback depend on the changed product areas, keep full installer validation on release candidates, and make the manual and scheduled release paths use the same validated artifacts.

## Decisions

- Daily CI keeps the repository scan and selects Super-agent, desktop profile, mobile, and Docker checks by changed paths. It runs on the `dev` pull request and does not repeat after merge. Server tests use one shard for small changes and four shards when at least 30 files under `superagent/` change.
- Daily CI does not run Windows, macOS, or Linux installer builds. The `dev` PR status waits only for the checks selected for that change.
- Preparing a release creates a versioned `release/v<version>` branch from `dev` or `main`, then opens a PR into `main` with commit summaries since the latest published release.
- When preparing from `dev`, the candidate merge includes the current `main` history and favors `dev` only for overlapping conflict hunks; non-conflicting changes from `main` remain included. Generated bundles are rebuilt on the candidate branch.
- A PR into `main` runs the full release validation once. The matrix stores the npm tarball, web assets, Windows installer, macOS archives, Linux packages, and a validation record under the candidate commit SHA.
- Release promotion has a manual entry that takes a merged PR number and a daily schedule at 12:00 China Standard Time. Both paths verify and promote the candidate's retained artifacts. They do not rebuild installers or the npm package.
- The scheduled release path compares product-code changes on `main` since the latest published stable GitHub release. It skips when there are no such changes. If changes exist without a merged, fully validated candidate at a newer version, it fails with instructions to prepare and merge one.
- A failed promotion can resume an existing draft release only when that draft's tag points at the same merge commit as the validated candidate.
- `docker-main.yml` remains a separate main-push workflow that tests and publishes the GHCR image.

## Operational boundary

GitHub scheduled workflows run from the repository's default branch. The daily release schedule becomes active after this workflow change reaches `main` through the release PR process. The `dev` branch remains the integration target for the CI/CD change.

## Acceptance

- A documentation-only dev change does not start product builds. The leak scan and stable dev status still run.
- Super-agent, desktop, mobile, Docker, and workflow changes select their corresponding daily checks.
- A daily CI job passes when every selected check succeeds and fails when a selected check fails.
- A release-preparation run creates a versioned PR whose description includes the commits since the latest published release.
- Full release validation produces artifacts and a record for the PR head SHA.
- Manual promotion publishes only after verifying that the merged PR, successful validation run, validation record, and retained artifacts correspond to that candidate.
- The scheduled promotion skips without product-code changes since the latest published stable release and otherwise promotes the latest eligible merged candidate.
- No local tests or builds are used to verify this workflow-only change. GitHub Actions provides the validation evidence.
