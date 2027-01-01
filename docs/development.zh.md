# 开发

[English](development.md)

## 从源码运行

桌面应用和固定版本的 DSH 使用 Node.js `^24.22.3 || >=26.13.1`。`superagent/` 包也支持 Node.js 25.x。

```powershell
npm --prefix superagent ci
npm --prefix superagent run build
npm --prefix app ci
npm --prefix app start
```

Windows 上可以直接运行 `.\start.ps1`，效果相同。

不使用桌面应用、想在自己的 DSH profile 中使用时，链接 [`superagent/`](../superagent/README.md)，并把
`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app` 和 `ds-superagent` 列为 profile bundles。

## 检查

按改动的包运行检查：

```powershell
npm --prefix superagent run typecheck
npm --prefix superagent run build
npm --prefix superagent test
npm --prefix superagent run lint
npm --prefix app test
node app/scripts/check-superagent-profile.mjs   # 用临时数据启动真实 profile
```

测试使用 `superagent/dsh/dev/mock-llm.mjs` 中的模拟模型，不需要 API Key。提交 Pull Request 前请阅读
[CONTRIBUTING.md](../CONTRIBUTING.md)，产品方向见 [docs/vision.zh.md](vision.zh.md)。CI/CD 说明见
[CI/CD 操作说明](dev/ci.zh.md)。

## 项目结构

| 目录 | 内容 |
|---|---|
| `superagent/` | `ds-superagent` DSH 包：Engine、Host、持久化、客户端界面、Office 工具和 Web 搜索 |
| `app/` | Electron 桌面应用：产品 profile、数据隔离、生命周期和打包 |
| `mobile/` | Expo 手机端 |
| `docker/` | 面向 NAS 和服务器的 Docker 镜像 |
| `docs/` | 愿景、设计、规格和发版记录 |
