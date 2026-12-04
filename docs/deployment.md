# Installation and deployment

[中文](deployment.zh.md)

## Desktop app

The desktop app ships its own DSH, so you do not need to install DSH first. Download the file for your system from
[Releases](https://github.com/IceFireIcer/DS-SuperAgent/releases/latest):

| System | File |
|---|---|
| Windows x64 | `DS-SuperAgent-<version>-win-x64.exe` |
| macOS Apple silicon | `DS-SuperAgent-<version>-mac-arm64.zip` |
| macOS Intel | `DS-SuperAgent-<version>-mac-x64.zip` |
| Linux x64 | `.AppImage` or `.deb` |

If your system warns about an unsigned app: on Windows select **More info** → **Run anyway**; on macOS open
**System Settings** → **Privacy & Security** and select **Open Anyway**.

## First start

1. Choose a data folder. The default is `~/.ds-superagent`.
2. Open **Settings** → **Models**, add a provider and its API key, then pick a model for Main, Router and Worker.
3. Chat with Main right away. Before you hand over work, create a project and choose its folder; Router and Worker
   stay idle until a project exists.

The app keeps all its data in its own folder. It never writes to your personal `~/.dsh`, and it leaves data from
older installs where it is.

## Docker

For NAS and Linux server deployment, see [`docker/README.md`](../docker/README.md).

## Build a desktop package

Packaging, runtime preparation, environment variables and desktop lifecycle details are in
[`app/README.md`](../app/README.md). Source setup and local checks are in [Development](development.md).
