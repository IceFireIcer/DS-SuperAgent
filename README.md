<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo.svg" alt="DS SuperAgent" width="260">
  </picture>
</p>

# DS SuperAgent

English | [中文](README.zh.md)

![version](https://img.shields.io/badge/version-v1.0.1-blue) ![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.1-4D6BFE) ![license](https://img.shields.io/badge/license-Apache_2.0-green)

DS SuperAgent is a desktop agent built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).
You talk to one assistant. When you hand it a real job, it writes the job down as a ticket, passes it to a worker,
and brings the checked result back into the same conversation. Work survives restarts, and you can see every step.

## Sponsors

<table>
<tr>
<td width="180" align="center"><a href="https://git.xztoken.top/register?aff=5Y7LG3DT4UHM"><img src="docs/images/sponsors/xgit.png" alt="XGit" width="120"></a></td>
<td>XGit is an AI API gateway. Get ¥0.5 in free credit when you sign up, use routes optimized for China Telecom, China Unicom and China Mobile, and top up at a 1:1 rate. QQ Group Number:1136413619 <br>Sign up: <a href="https://git.xztoken.top/register?aff=5Y7LG3DT4UHM">XGit</a></td>
</tr>
</table>

## How it works

| Layer | What it does |
|---|---|
| **Main** | Talks to you. Answers questions, accepts work, asks you when it needs a decision, and reports the result. |
| **Router** | Turns accepted work into a durable ticket and assigns it. |
| **Worker** | Runs the ticket in its own session and submits the result with evidence. |

Main, Router and Worker are separate DSH sessions, each with its own model. You only write to Main; Router and Worker
sessions are visible but read-only. Tickets, assignments, questions and delivery history are stored on disk, so a
restart or reconnect continues where it stopped.

Workers can use files, Office documents, the browser, memory, MCP tools, saved credentials and schedules. Work runs on
this computer or on a paired remote device; the product never switches between them without telling you.

## Install

Download the desktop app from [Releases](https://github.com/IceFireIcer/DS-SuperAgent/releases/latest). Platform
files, first-start setup, data isolation and Docker deployment are in
[Installation and deployment](docs/deployment.md).

## Connect a phone

The [Expo companion](mobile/README.md) connects to Main through an end-to-end encrypted relay. A new pairing can only
read; sending messages needs explicit permission on the computer. The phone cannot change desktop settings,
credentials or files. There is no app store release yet; build it from source.

## CI/CD

| Scenario | Workflow | Trigger | What it does | Required check |
|---|---|---|---|---|
| Daily development PR → `dev` | [`ci.yml`](.github/workflows/ci.yml) | PR to `dev`, or manual dispatch | Runs changed-area checks for Super-agent, desktop, mobile and Docker; does not build installers | `Dev CI status` |
| Release candidate PR → `main` | [`release-pr.yml`](.github/workflows/release-pr.yml) and [`release-validation.yml`](.github/workflows/release-validation.yml) | Release PR, successful preparation or manual recovery by preparation run ID | Verify the Server matrix, PTY, desktop profile, mobile types and Windows/macOS/Linux and npm packages, then record the results | `Release validation record` |
| Prepare a release | [`release-prepare.yml`](.github/workflows/release-prepare.yml) | Manual dispatch | Creates `release/vX.Y.Z` from `dev`, syncs versions, builds the client and opens the PR to `main` | — |
| Sync `dev` into `main` | [`sync-dev-main.yml`](.github/workflows/sync-dev-main.yml) | Manual dispatch | Opens or refreshes a non-release `dev -> main` PR; builds, tests and publishes nothing | — |
| Publish a release | [`release.yml`](.github/workflows/release.yml) (Release promotion) | Manual dispatch with a merged PR number, or daily at 12:00 China time | Consumes the validated artifacts; does not rebuild or retest; publishes npm and GitHub Release | — |
| Docker after merge | [`docker-main.yml`](.github/workflows/docker-main.yml) | Push to `main` | Builds, tests and publishes the GHCR image | Independent of Release promotion |

The normal release path is `Prepare release PR` → `release/vX.Y.Z` PR to `main` → release validation → merge → Release promotion with that PR number. See [CI and release flow](docs/dev/ci.md) for details.

The sync workflow itself runs no checks. `main` currently requires `Release validation record`, so merging a sync PR may require a maintainer's admin override.

## Development

See [Development](docs/development.md) for source setup, checks and the repository layout. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and [docs/vision.md](docs/vision.md) for the
product direction.

## Disclaimer

DS SuperAgent is an independent community project. It is not an official DeepSeek product and is not affiliated with,
endorsed by or sponsored by DeepSeek. "DeepSeek" and "DeepSeek Harness" are trademarks of their owners.

## License

[Apache-2.0](LICENSE). Created and maintained by [IceFireIcer](https://github.com/IceFireIcer).
