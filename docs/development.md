# Development

[中文](development.zh.md)

## Run from source

Use Node.js `^24.22.3 || >=26.13.1` for the desktop app and its pinned DSH. The `superagent/` package also supports Node.js 25.x.

```powershell
npm --prefix superagent ci
npm --prefix superagent run build
npm --prefix app ci
npm --prefix app start
```

On Windows, `.\start.ps1` does the same in one step.

To use the package in your own DSH profile without the desktop app, link [`superagent/`](../superagent/README.md)
and list `@deepseek-ai/dsh-base`, `@deepseek-ai/dsh-web-app` and `ds-superagent` as profile bundles.

## Checks

Run checks for the package you changed:

```powershell
npm --prefix superagent run typecheck
npm --prefix superagent run build
npm --prefix superagent test
npm --prefix superagent run lint
npm --prefix app test
node app/scripts/check-superagent-profile.mjs   # boots the real profile on throwaway data
```

Tests use the mock model in `superagent/dsh/dev/mock-llm.mjs` and need no API key. Read
[CONTRIBUTING.md](../CONTRIBUTING.md) before opening a pull request, and [docs/vision.md](vision.md) for the
product direction. CI/CD behaviour is described in [CI and release flow](dev/ci.md).

## Project layout

| Directory | Contents |
|---|---|
| `superagent/` | The `ds-superagent` DSH package: Engine, Host, persistence, client UI, Office tools and web search |
| `app/` | Electron desktop app: product profile, data isolation, lifecycle and packaging |
| `mobile/` | Expo phone companion |
| `docker/` | Docker image for NAS and servers |
| `docs/` | Vision, designs, specifications and release records |
