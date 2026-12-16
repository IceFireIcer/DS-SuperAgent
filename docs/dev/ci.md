# CI and release flow

[中文操作说明](ci.zh.md)

The repository workflows cover daily checks, release preparation, release validation, release promotion, non-release branch synchronization and Docker.

## 1. Daily checks on `dev`

`.github/workflows/ci.yml` runs on pushes to `dev`, pull requests targeting `dev` and manual dispatches. The repository scan always runs. `dorny/paths-filter` selects Super-agent, desktop, mobile and Docker checks by changed paths. A manual dispatch enables every scope. Super-agent checks cover generated bundles, build, typecheck, lint, client tests and targeted Server tests.

**Change scope** selects the Server smoke tests and tests affected by the diff once. A manual run without a base uses the smoke set. The planner assigns `product-terminal.test.mjs` to a separate Ubuntu runner when selected. It targets 90 seconds of estimated work per Windows runner, using two to six parallel runners, or one for a single file. Each runner processes its files serially. The planner places the longest tests first on the least loaded runner. The initial estimates in `scripts/superagent-ci-tests.mjs` come from [daily CI](https://github.com/IceFireIcer/DS-SuperAgent/actions/runs/49210266006) and [release validation](https://github.com/IceFireIcer/DS-SuperAgent/actions/runs/48471838428). Unlisted files count as eight seconds each.

The Actions summary lists files and estimated time by shard. Each shard reports its elapsed time including the local build. **Super-agent CI** requires every planned shard to succeed and return its own completion record. To preview a plan without running tests, set `CI_TEST_BASE` to the base commit and run `node scripts/superagent-ci-tests.mjs --plan-daily` from the repository root.

Daily CI does not build installers. The stable **Dev CI status** check waits for the selected jobs and can be required for `dev` branch protection.

## 2. Prepare and validate a release candidate

Run **Prepare release PR** and select the source branch and version policy. The workflow uses the highest version among the published release, `main` and the prepared checkout. If `main` has already accepted `1.4.0` while the published release is `v1.3.6`, a patch produces `1.4.1`. Automatic sizing counts changes since `1.4.0` landed. The `release/v<version> -> main` PR still lists commits since the latest published release.

**Release PR validation** and the preparation completion event both start **DS-SuperAgent release validation**. They share a concurrency group keyed by the preparation run ID. Validation checks the PR head, version and tree against the preparation artifact. It runs the full Server matrix, PTY lifecycle, desktop profile, mobile typecheck, Windows/macOS/Linux package checks and npm packaging. Each preparation attempt starts the full matrix automatically once. The queued trigger reuses complete results or links to the failed or cancelled run. Maintainers can retry the original run or dispatch validation manually.

To recover a missing or failed validation, select **DS-SuperAgent release validation → Run workflow** on `main`. Enter the number after `/actions/runs/` in the original **Prepare release PR** URL as `prepare_run_id`. Verify that **Release validation record** succeeds on the candidate commit before merging.

## 3. Sync `dev` into `main` without a release

For a non-release branch synchronization, run **Sync dev to main**. It only opens or refreshes a `dev -> main` pull request; it does not build, test, publish or change version metadata. The PR body lists the commits and states that merging it does not publish a release.

The workflow itself performs no checks. `main` currently requires **Release validation record**, so a sync PR may need a maintainer's admin merge (the repository does not enforce rules for admins) unless the branch-protection policy is adjusted. It never creates a release.

## 4. Promote the validated release

**Release promotion** supports two entry points:

- Manual: after merging the release PR, run **Release promotion → Run workflow** and enter its PR number.
- Scheduled: every day at 12:00 China Standard Time, the workflow compares `main` with the latest published stable release. With no product-code changes it skips. Otherwise it locates the latest merged release candidate with a newer package version, verifies its successful validation run and retained artifacts, then publishes the release.

Promotion downloads the tested installer and npm artifacts, verifies their checksums, creates or resumes the matching draft release, publishes the tested npm tarball, waits for that version to become visible in the npm registry, attaches the assets, and makes the GitHub release public. It does not rebuild the packages. Validation artifacts are retained for 14 days. The scheduled workflow becomes active after this workflow version reaches the repository's default branch, `main`.

## Docker image

`.github/workflows/docker-main.yml` runs after a push to `main`. It tests the Docker image, then publishes the SHA-specific and `latest` tags to GHCR.
