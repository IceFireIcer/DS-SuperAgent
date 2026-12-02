# CI and release flow

## Daily changes

A pull request into `dev` and a push to `dev` use the daily path:

- Repository script tests, implementation evidence checks, product naming and the tracked-file leak scan always run.
- Changed packages run in parallel. Super-agent changes run the generated-client check, build, typecheck, lint and product-client tests; the daily Server selection is the smoke set plus directly related regression tests.
- Desktop package checks run when `app/` or `superagent/` changes, because both are embedded in the desktop client.
- Mobile typecheck runs when `mobile/` or `superagent/` changes.
- Docker build and migration checks run only when Docker inputs change.
- A new push cancels the previous daily run for the same pull request.

Package checks are split by platform. Windows runs the complete package lifecycle, macOS verifies both architectures, and Linux verifies the AppImage and deb. They do not run for documentation-only changes.

## Pull requests into main

A pull request into `main` is the release validation run. It executes the full Server matrix on Windows, the Ubuntu PTY job, all product-client tests, the app profile test, mobile typecheck, every desktop package check, and Docker. The Windows, macOS, Linux and npm packages from this run are kept as artifacts. A validation record is attached only after `Test result` confirms every required job passed.

`Test result` remains the single branch-protection check. It still evaluates the jobs required by the changed paths, so a skipped package job does not block an unrelated pull request.

## Main and dev pushes

Pushes to `dev` run the daily selection. Pushes to `main` validate the merged tree with the same change-scope rules. Release promotion does not build again: it reads the artifacts and validation record from the successful `dev -> main` pull-request run.

## Full validation

Use **DS-SuperAgent CI → Run workflow** with `full` enabled to run every check regardless of paths. The four Windows Server shards and the Ubuntu PTY job cover the complete Server test set. `desktop_packages` runs the package matrix without the full Server matrix; `desktop_preview` only builds the Windows x64 preview candidate.

## Release promotion

The release flow has two manual steps:

1. Run **Prepare release PR** with the desired bump policy. It creates a `release/v<version>` branch from `dev`, updates all package versions, rebuilds `dsh/client.js`, and opens the pull request into `main`.
2. After that pull request is fully validated and merged, run **Release promotion** with its pull-request number. It verifies the successful validation run, downloads its artifacts, creates the draft release, writes the desktop build record, publishes the already-tested npm tarball, attaches every package, and only then makes the release public.

The release job never runs `npm build`, `npm run dist`, or `electron-builder`. `npm publish` uses the `.tgz` built and uploaded by the validation run. If a platform artifact is missing, the promotion fails before publishing.
