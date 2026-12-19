# CI/CD 操作说明

仓库的 GitHub Actions 工作流覆盖日常检查、发版准备、发布验证、Release 发布、非发版分支同步和 Docker。

## 一、`dev` 日常检查

`.github/workflows/ci.yml` 在推送到 `dev`、PR 目标为 `dev` 或手动运行时触发。仓库扫描始终运行。`dorny/paths-filter` 按改动路径选择 Super-agent、桌面、移动端和 Docker 检查，手动运行会启用全部范围。Super-agent 检查覆盖生成文件、构建、类型、lint、客户端测试和定向 Server 测试。

**Change scope** 统一选出 Server 冒烟测试和本次改动影响的测试。手动运行且没有基准提交时使用冒烟集。选中的 `product-terminal.test.mjs` 由独立的 Ubuntu Runner 执行。其余文件以每个 Windows Runner 预计 90 秒为目标，分配给 2 至 6 台并行 Runner，只有一个文件时使用一台。每台 Runner 内部串行执行。分片时按预计耗时从长到短依次分配给当前负载最小的 Runner。`scripts/superagent-ci-tests.mjs` 的初始权重取自[日常 CI](https://github.com/IceFireIcer/DS-SuperAgent/actions/runs/49210266006) 和[发布验证](https://github.com/IceFireIcer/DS-SuperAgent/actions/runs/48471838428)，未列出的文件按 8 秒估算。

Actions 摘要列出各分片的文件和预计耗时，每个分片还会报告包含本机构建的实际耗时。**Super-agent CI** 要求计划中的每个分片都成功并返回各自的完成回执。要预览分片计划，可将 `CI_TEST_BASE` 设为基准提交，在仓库根目录运行 `node scripts/superagent-ci-tests.mjs --plan-daily`，该命令不会执行测试。

日常 CI 不打 Windows、macOS 或 Linux 安装包。稳定检查 **Dev CI status** 等待本次被选中的检查完成，可设为 `dev` 的 Required check。

## 二、准备并验证发版候选

在 Actions 中运行 **Prepare release PR**，选择版本升级方式和来源分支。工作流取正式发布版本、`main` 和准备合并后的代码中最高的版本号作为基准。例如 `main` 已合入 `1.4.0`，正式版仍为 `v1.3.6` 时，选择补丁会得到 `1.4.1`。自动策略从 `1.4.0` 合入的提交起统计改动。更新日志覆盖上次公开的稳定版 `v1.3.6` 以来的实际变化。

### 配置双语更新日志

在仓库 **Settings → Secrets and variables → Actions** 中配置下列三项。首次使用时，若新工作流只在 `dev`，请在 **Use workflow from** 选择 `dev`，来源分支也选择开发分支。

| 类型 | 名称 | 填写内容 |
| --- | --- | --- |
| Variable | `RELEASE_NOTES_BASE_URL` | OpenAI 兼容接口的 HTTPS 基础地址，含服务商要求的版本路径。CI 自动追加 `/chat/completions`。 |
| Variable | `RELEASE_NOTES_MODEL` | 服务商提供的模型 ID |
| Secret | `RELEASE_NOTES_API_KEY` | 发版准备步骤专用的 API 密钥 |

CI 结合上次发布的原始 PR 提交和候选文件差异，筛选本次产品改动。模型接收限长的提交摘要、文件名、关联 PR 的 Changelog 和 Issue 标题。大批改动分批整理后合并去重。Actions 摘要按条目记录来源提交，PR 下方折叠显示提交清单。

合并前在发版 PR 的 **Changelog** 内核对重大变更、新增功能、功能优化和问题修复。可直接编辑中英文条目，保留 `<!-- release-notes: … -->`、`<!-- /release-notes -->` 两行、版本标题和完整对比链接。

缺少配置、模型超时、额度不足或内容校验失败时，CI 在 Actions 摘要中注明原因并自动使用筛选后的提交标题及对比链接，标题可能只有英文。暂时性错误每次请求最多重试一次。仅涉及内部维护时使用简短的双语说明。

### 验证候选

**Release PR validation** 和准备成功事件都能触发 **DS-SuperAgent release validation**，同一个准备运行 ID 触发的验证会排队执行。工作流核对准备记录中的 PR、提交、版本及文件树，运行完整 Server 矩阵、PTY 生命周期、桌面 profile、移动端类型检查、Windows/macOS/Linux 安装包检查和 npm 打包。同一次准备的候选只自动启动一轮完整验证。排队的入口会复用成功记录和产物。原验证失败或取消时，排队的入口会报告原运行链接，维护者可在原运行中重试或手动补跑。

验证缺失或失败时，打开原 **Prepare release PR** 的运行页面，复制网址中 `/actions/runs/` 后面的数字。在 `main` 上选择 **DS-SuperAgent release validation → Run workflow**，将数字填入 `prepare_run_id`。合并前确认候选提交的 **Release validation record** 已通过。

## 三、同步 `dev` 到 `main`（不发版）

只做分支同步时，运行 **Sync dev to main**。它只创建或刷新 `dev -> main` PR，不构建、不测试、不发布，也不修改版本号。PR 正文会列出待同步提交，并注明合并不会发布 Release。

这个 workflow 本身不做任何检测。`main` 当前要求 **Release validation record**，因此同步 PR 可能需要维护者使用管理员合并（仓库当前不强制管理员遵守规则），除非另调整分支保护策略。它不会创建 Release。

## 四、发布已验证候选

手动和定时发布均从已合并 PR 读取同一份日志。新建草稿时核对版本、候选提交、上次正式版标签和提交。区块缺失、格式损坏或基准变化时，按当前发布范围重新生成基础日志。恢复同一候选的发布时保留已有 GitHub Release 草稿正文及人工修改。

**Release promotion** 有手动和定时两种触发方式。

- 手动发布：发版 PR 合并后运行 **Release promotion → Run workflow**，输入已合并的 PR 编号。
- 定时发布：每天北京时间 12:00 检查 `main`。如果最新正式 Release 后没有产品代码变更，workflow 跳过。发现变更时，它会找出最新的、版本号高于正式 Release 且已通过完整验证的合并候选，然后校验并发布已有产物。

发布流程下载已经验证的安装包和 npm 包、校验 SHA256、创建或恢复同一候选的 draft release、发布已测试的 npm tarball、等待 npm 实际可见、附加所有资产，最后公开 GitHub Release。发布阶段不再重建安装包。验证产物保留 14 天。GitHub 仅从仓库默认分支执行定时 workflow，因此定时发布会在本次改动通过发版流程进入 `main` 后启用。

## Docker 镜像

`.github/workflows/docker-main.yml` 在提交进入 `main` 后触发。它构建并测试镜像，然后推送 SHA 标签与 `latest` 到 GHCR。
