# CI and release flow

[中文操作说明](ci.zh.md)

The repository workflows cover daily checks, release preparation, release validation, release promotion, non-release branch synchronization and Docker.

## 1. Daily checks on `dev`

`.github/workflows/ci.yml` runs on pushes to `dev`, pull requests targeting `dev` and manual dispatches. The repository scan always runs. `dorny/paths-filter` selects Super-agent, desktop, mobile and Docker checks by changed paths. A manual dispatch enables every scope. Super-agent checks cover generated bundles, build, typecheck, lint, client tests and targeted Server tests.

**Change scope** selects the Server smoke tests and tests affected by the diff once. A manual run without a base uses the smoke set. The planner assigns `product-terminal.test.mjs` to a separate Ubuntu runner when selected. It targets 90 seconds of estimated work per Windows runner, using two to six parallel runners, or one for a single file. Each runner processes its files serially. The planner places the longest tests first on the least loaded runner. The initial estimates in `scripts/superagent-ci-tests.mjs` come from [daily CI](https://github.com/IceFireIcer/DS-SuperAgent/actions/runs/49210266006) and [release validation](https://github.com/IceFireIcer/DS-SuperAgent/actions/runs/48471838428). Unlisted files count as eight seconds each.

The Actions summary lists files and estimated time by shard. Each shard reports its elapsed time including the local build. **Super-agent CI** requires every planned shard to succeed and return its own completion record. To preview a plan without running tests, set `CI_TEST_BASE` to the base commit and run `node scripts/superagent-ci-tests.mjs --plan-daily` from the repository root.

Daily CI does not build installers. The stable **Dev CI status** check waits for the selected jobs and can be required for `dev` branch protection.

## 2. Prepare and validate a release candidate

Run **Prepare release PR** and select the source branch and version policy. The workflow uses the highest version among the published release, `main` and the prepared checkout. If `main` has already accepted `1.4.0` while the published release is `v1.3.6`, a patch produces `1.4.1`. Automatic sizing counts changes since `1.4.0` landed. Release notes cover changes since the last public stable release, `v1.3.6` in this example.

### Configure bilingual release notes

Set these values in **Settings → Secrets and variables → Actions**. When the new workflow is available only on `dev`, select `dev` under **Use workflow from** and choose the development branch as the source for the first run.

| Type | Name | Value |
| --- | --- | --- |
| Variable | `RELEASE_NOTES_BASE_URL` | HTTPS base URL of the OpenAI-compatible API including any required version path. CI appends `/chat/completions`. |
| Variable | `RELEASE_NOTES_MODEL` | Provider model ID |
| Secret | `RELEASE_NOTES_API_KEY` | Dedicated API key for the release notes preparation step |

CI compares the original release PR history with the candidate file changes to identify product commits. The model receives bounded commit summaries, filenames, linked PR Changelog entries and issue titles. Large releases are summarized in batches and consolidated. The Actions summary lists source commits per item. The PR includes a collapsed commit list.

Before merging, review breaking changes, features, improvements and fixes under **Changelog**. Edit the Chinese and English bullets in place. Keep the `<!-- release-notes: … -->` and `<!-- /release-notes -->` lines, version heading and comparison link.

Missing configuration, timeouts, quota limits and invalid responses trigger an automatic fallback to filtered commit titles and a comparison link. Titles may be English only. The Actions summary records the reason. A transient request failure gets one retry. Internal maintenance releases get a short bilingual message.

### Validate the candidate

**Release PR validation** and the preparation completion event both start **DS-SuperAgent release validation**. They share a concurrency group keyed by the preparation run ID. Validation checks the PR head, version and tree against the preparation artifact. It runs the full Server matrix, PTY lifecycle, desktop profile, mobile typecheck, Windows/macOS/Linux package checks and npm packaging. Each preparation attempt starts the full matrix automatically once. The queued trigger reuses complete results or links to the failed or cancelled run. Maintainers can retry the original run or dispatch validation manually.

To recover a missing or failed validation, select **DS-SuperAgent release validation → Run workflow** on `main`. Enter the number after `/actions/runs/` in the original **Prepare release PR** URL as `prepare_run_id`. Verify that **Release validation record** succeeds on the candidate commit before merging.

## 3. Sync `dev` into `main` without a release

For a non-release branch synchronization, run **Sync dev to main**. It only opens or refreshes a `dev -> main` pull request; it does not build, test, publish or change version metadata. The PR body lists the commits and states that merging it does not publish a release.

The workflow itself performs no checks. `main` currently requires **Release validation record**, so a sync PR may need a maintainer's admin merge (the repository does not enforce rules for admins) unless the branch-protection policy is adjusted. It never creates a release.

## 4. Promote the validated release

Manual and scheduled promotion read the same reviewed notes from the merged PR. Creating a draft checks the version, candidate SHA and previous stable tag and commit. Missing, malformed or stale notes trigger a fresh basic summary against the current baseline. Resuming the same candidate preserves the existing GitHub Release draft, including manual edits.

**Release promotion** supports two entry points:

- Manual: after merging the release PR, run **Release promotion → Run workflow** and enter its PR number.
- Scheduled: every day at 12:00 China Standard Time, the workflow compares `main` with the latest published stable release. With no product-code changes it skips. Otherwise it locates the latest merged release candidate with a newer package version, verifies its successful validation run and retained artifacts, then publishes the release.

Promotion downloads the tested installer and npm artifacts, verifies their checksums, creates or resumes the matching draft release, publishes the tested npm tarball, waits for that version to become visible in the npm registry, attaches the assets, and makes the GitHub release public. It does not rebuild the packages. Validation artifacts are retained for 14 days. The scheduled workflow becomes active after this workflow version reaches the repository's default branch, `main`.

## Docker image

`.github/workflows/docker-main.yml` runs after a push to `main`. It tests the Docker image, then publishes the SHA-specific and `latest` tags to GHCR.
