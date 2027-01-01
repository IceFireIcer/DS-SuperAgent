<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo.svg" alt="DS SuperAgent" width="260">
  </picture>
</p>

# DS SuperAgent

[English](README.md) | 中文

![版本](https://img.shields.io/badge/版本-v1.0.1-blue) ![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.1-4D6BFE) ![许可](https://img.shields.io/badge/许可-Apache_2.0-green)

DS SuperAgent 是基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的桌面 Agent。
你只和一个助手对话。交给它一件真正要做的事，它会把任务记成工单、交给执行者，再把核验过的结果带回同一个对话。
任务在重启后依然保留，每一步都看得到。

## 赞助

<table>
<tr>
<td width="180" align="center"><a href="https://git.xztoken.top/register?aff=5Y7LG3DT4UHM"><img src="docs/images/sponsors/xgit.png" alt="XGit" width="120"></a></td>
<td>XGit 是一个 AI API 网关。注册即送 0.5 元额度，电信、联通、移动三网优化，充值一比一到账 QQ群:1136413619。<br>立即注册：<a href="https://git.xztoken.top/register?aff=5Y7LG3DT4UHM">XGit</a></td>
</tr>
</table>

## 工作方式

| 层 | 职责 |
|---|---|
| **Main** | 和你对话：回答问题、接下任务、需要你决定时提问、最后汇报结果。 |
| **Router** | 把接下的任务变成持久工单并分派出去。 |
| **Worker** | 在独立会话里执行工单，连同证据一起提交结果。 |

Main、Router、Worker 是三个独立的 DSH 会话，可以各用各的模型。你只向 Main 发消息；Router 和 Worker
的会话可以查看，但只读。工单、分派、提问和交付历史都存在磁盘上，重启或重连后从中断处继续。

Worker 可以使用文件、Office 文档、浏览器、记忆、MCP 工具、已保存的凭据和日程。任务在本机或已配对的远端设备上运行，
产品不会在你不知情的情况下切换执行位置。

## 安装

从 [Releases](https://github.com/IceFireIcer/DS-SuperAgent/releases/latest) 下载桌面应用。各平台文件、首次启动、
数据隔离和 Docker 部署见[安装与部署](docs/deployment.zh.md)。

## 连接手机

[Expo 手机端](mobile/README.md)通过端到端加密中继连接 Main。新配对的设备只能查看；发消息需要在电脑上明确授权。
手机端不能修改桌面设置、凭据或文件。目前没有应用商店版本，需要从源码构建。

## CI/CD

| 场景 | 工作流 | 触发方式 | 主要作用 | 必需检查 |
|---|---|---|---|---|
| 日常开发 PR → `dev` | [`ci.yml`](.github/workflows/ci.yml) | PR 到 `dev`，或手动触发 | 按改动路径检查 Super-agent、桌面、移动端和 Docker；不构建安装包 | `Dev CI status` |
| 发版候选 PR → `main` | [`release-pr.yml`](.github/workflows/release-pr.yml) 和 [`release-validation.yml`](.github/workflows/release-validation.yml) | 发版 PR、准备成功或按准备工作流的运行 ID 手动恢复 | 检查 Server 矩阵、PTY、桌面 profile、移动端类型、Windows/macOS/Linux 安装包和 npm 包，生成验证记录 | `Release validation record` |
| 准备版本 | [`release-prepare.yml`](.github/workflows/release-prepare.yml) | 手动触发 | 从 `dev` 创建 `release/vX.Y.Z`，同步版本、构建客户端并向 `main` 开 PR | — |
| 同步 `dev` 到 `main` | [`sync-dev-main.yml`](.github/workflows/sync-dev-main.yml) | 手动触发 | 创建或刷新非发版的 `dev -> main` PR；不构建、不测试、不发布 | — |
| 正式发布 | [`release.yml`](.github/workflows/release.yml)（Release promotion） | 手动输入已合并 PR 编号，或每天 12:00 定时 | 消费已验证产物，不重新构建或测试；发布 npm 和 GitHub Release | — |
| 合并后的 Docker | [`docker-main.yml`](.github/workflows/docker-main.yml) | push 到 `main` | 构建、测试并推送 GHCR 镜像 | 独立于 Release promotion |

正常发布路径是 `Prepare release PR` → `release/vX.Y.Z` PR → `main` → release validation → 合并 → 用该 PR 编号运行 Release promotion。详细说明见 [CI/CD 操作说明](docs/dev/ci.zh.md)。

同步 workflow 本身不跑检测。`main` 当前要求 `Release validation record`，因此合并同步 PR 可能需要维护者使用管理员绕过。

## 开发

源码环境、检查命令和项目结构见[开发](docs/development.zh.md)。提交 Pull Request 前请阅读
[CONTRIBUTING.md](CONTRIBUTING.md)，产品方向见 [docs/vision.zh.md](docs/vision.zh.md)。

## 免责声明

DS SuperAgent 是独立的社区项目，**不是 DeepSeek 官方产品**，与 DeepSeek 没有隶属、认可或赞助关系。
“DeepSeek”“DeepSeek Harness”是各自所有者的商标。

## 许可

[Apache-2.0](LICENSE)。作者与维护者：[IceFireIcer](https://github.com/IceFireIcer)。
