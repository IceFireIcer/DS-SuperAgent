# CI/CD 操作说明

仓库有六个 GitHub Actions workflow，分别覆盖日常检查、发版准备、发布验证、Release 发布、非发版分支同步和 Docker。

## 一、`dev` 日常检查

`.github/workflows/ci.yml` 在推送到 `dev`、PR 目标为 `dev` 或手动运行时触发。仓库扫描始终运行。`dorny/paths-filter` 按改动路径选择 Super-agent、桌面、移动端和 Docker 检查，手动运行会启用全部范围。Super-agent 检查覆盖生成文件、构建、类型、lint、客户端测试和定向 Server 测试。

**Change scope** 统一选出 Server 冒烟测试和本次改动影响的测试。手动运行且没有基准提交时使用冒烟集。选中的 `product-terminal.test.mjs` 由独立的 Ubuntu Runner 执行。其余文件以每个 Windows Runner 预计 90 秒为目标，分配给 2 至 6 台并行 Runner，只有一个文件时使用一台。每台 Runner 内部串行执行。分片时按预计耗时从长到短依次分配给当前负载最小的 Runner。`scripts/superagent-ci-tests.mjs` 的初始权重取自[日常 CI](https://github.com/IceFireIcer/DS-SuperAgent/actions/runs/49210266006) 和[发布验证](https://github.com/IceFireIcer/DS-SuperAgent/actions/runs/48471838428)，未列出的文件按 8 秒估算。

Actions 摘要列出各分片的文件和预计耗时，每个分片还会报告包含本机构建的实际耗时。**Super-agent CI** 要求计划中的每个分片都成功并返回各自的完成回执。要预览分片计划，可将 `CI_TEST_BASE` 设为基准提交，在仓库根目录运行 `node scripts/superagent-ci-tests.mjs --plan-daily`，该命令不会执行测试。

日常 CI 不打 Windows、macOS 或 Linux 安装包。稳定检查 **Dev CI status** 等待本次被选中的检查完成，可设为 `dev` 的 Required check。

## 二、准备并验证发版候选

在 Actions 中运行 **Prepare release PR**。选择版本升级方式和来源分支，通常使用 `dev`。它会创建 `release/v<版本号>` 分支，并向 `main` 自动开 PR。PR 简介会列出上次正式发布以来的提交摘要。

这个 `release/v<版本号> -> main` PR 自动启动 **DS-SuperAgent release validation**，运行完整 Server 矩阵、PTY 生命周期、桌面 profile、移动端类型检查、Windows/macOS/Linux 安装包检查、Docker 检查和 npm 打包。workflow 保存与 PR head SHA 对应的安装包、npm tarball 和验证记录。如果 GitHub 暂停了由 `GITHUB_TOKEN` 创建 PR 启动的 workflow，在 PR 页面批准一次即可。如果生成的 PR 因 GitHub 抑制 `GITHUB_TOKEN` 创建 PR 的 `pull_request` 事件而完全没有 check run，可对 release 分支手动运行 **DS-SuperAgent release validation**，或用交互账号重新创建/重新打开该 PR。

只想手动构建和验证候选安装包时，在 Actions 中选择 **DS-SuperAgent release validation → Run workflow**，并在分支选择器中选择候选分支，例如 `release/v1.3.0`。它只生成验证结果和产物，不会发布 Release。不要同时为同一个 SHA 再手动运行一次，否则会重复整套矩阵。

## 三、同步 `dev` 到 `main`（不发版）

只做分支同步时，运行 **Sync dev to main**。它只创建或刷新 `dev -> main` PR，不构建、不测试、不发布，也不修改版本号。PR 正文会列出待同步提交，并注明合并不会发布 Release。

这个 workflow 本身不做任何检测。`main` 当前要求 **Release validation record**，因此同步 PR 可能需要维护者使用管理员合并（仓库当前不强制管理员遵守规则），除非另调整分支保护策略。它不会创建 Release。

## 四、发布已验证候选

**Release promotion** 有手动和定时两种触发方式。

- 手动发布：发版 PR 合并后运行 **Release promotion → Run workflow**，输入已合并的 PR 编号。
- 定时发布：每天北京时间 12:00 检查 `main`。如果最新正式 Release 后没有产品代码变更，workflow 跳过。发现变更时，它会找出最新的、版本号高于正式 Release 且已通过完整验证的合并候选，然后校验并发布已有产物。

发布流程下载已经验证的安装包和 npm 包、校验 SHA256、创建或恢复同一候选的 draft release、发布已测试的 npm tarball、等待 npm 实际可见、附加所有资产，最后公开 GitHub Release。发布阶段不再重建安装包。验证产物保留 14 天。GitHub 仅从仓库默认分支执行定时 workflow，因此定时发布会在本次改动通过发版流程进入 `main` 后启用。

## Docker 镜像

`.github/workflows/docker-main.yml` 在提交进入 `main` 后触发。它构建并测试镜像，然后推送 SHA 标签与 `latest` 到 GHCR。
