# CI and release flow

## Daily changes

A pull request into `dev` and a push to `dev` use `.github/workflows/ci.yml`, the daily path:

- Repository script tests, implementation evidence checks, product naming and the tracked-file leak scan always run.
- `dorny/paths-filter` selects changed packages. Super-agent changes run the generated-client check, build, typecheck, lint and product-client tests; the daily Server selection is the smoke set plus directly related regression tests.
- `app/` or `superagent/` changes also run lightweight Windows, macOS arm64/x64 and Linux package smoke checks.
- Mobile typecheck runs when `mobile/`, `superagent/src/phone-link/`, or the shared package metadata changes.
- Docker build and migration checks run only when Docker inputs change.
- A new push cancels the previous daily run for the same pull request.
- Daily Server tests use one shard for small changes and four shards when more than 30 files under `superagent/` change.

Daily package smoke checks build and open the platform package, but keep the full installation, update and visual matrices out of the `dev` feedback loop. The complete matrix runs only in release validation.

Docker images are published by `.github/workflows/docker-main.yml` only after a commit lands on `main`.

## Pull requests into main

A pull request into `main` is the release validation run in `.github/workflows/release-validation.yml`. It executes the full Server matrix on Windows, the Ubuntu PTY job, all product-client tests, the app profile test, mobile typecheck, every desktop package check, and Docker. The Windows, macOS, Linux and npm packages from this run are kept as artifacts. A validation record is attached only after every required job passes.

**Prepare release PR** uses the repository's `GITHUB_TOKEN` to open the pull request. GitHub puts its validation run in the approval-required state. A collaborator with write access can select **Approve workflows to run** in the PR's merge box to start that run. Subsequent commits to the PR trigger validation of the new head.

There is no aggregate `Test result` gate. The workflow exposes the individual jobs for branch-protection selection, and the `Release validation record` job only collects the evidence after the matrix succeeds.

## Main and dev pushes

Pushes to `dev` run the daily selection. A `main` merge is the merge of a fully validated `dev -> main` pull request, so it does not rebuild the release matrix. Release promotion reads the artifacts and validation record from the successful pull-request run.

## Full validation

Use **DS-SuperAgent release validation → Run workflow** to run the complete matrix regardless of paths. The four Windows Server shards and the Ubuntu PTY job cover the complete Server test set, and the Windows, macOS and Linux package jobs produce the release artifacts.

## Release promotion

The release flow has two manual steps:

1. Run **Prepare release PR** with the desired bump policy. It creates a `release/v<version>` branch from `dev`, updates all package versions, rebuilds `dsh/client.js`, and opens the pull request into `main`.
2. After that pull request is fully validated and merged, run **Release promotion** with its pull-request number. It verifies the successful validation run, downloads its artifacts, creates the draft release, writes the desktop build record, publishes the already-tested npm tarball, attaches every package, and only then makes the release public.

The release job never runs `npm build`, `npm run dist`, or `electron-builder`. `npm publish` uses the `.tgz` built and uploaded by the validation run. If a platform artifact is missing, the promotion fails before publishing.
