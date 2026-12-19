# 发版验收清单

**Prepare release PR** 从 `dev` 创建 `release/v<version>` 分支，同步版本、重建客户端，并自动向 `main` 提 PR。PR 描述包含更新日志和折叠的提交明细。这个发版 PR 触发 **DS-SuperAgent release validation**，运行完整 Server 矩阵和 Windows、macOS、Linux、npm 包矩阵，并保存验证记录与全部发布产物。若 GitHub 要求批准由 `GITHUB_TOKEN` 创建的 PR workflow，在 PR 页面批准后等待该矩阵完成。

手动发布时，合并验证通过的发版 PR 后，运行 **Release promotion** 并填入 PR 编号。它只下载该 PR head SHA 的验证产物，不会重新构建包；验证记录、桌面包 build record 和 npm SHA256SUMS 全部匹配后，才发布 npm 和 GitHub release。每天北京时间 12:00 的定时运行也会自动发布已合并且通过完整验证的新候选。如果上次正式 Release 后没有产品代码变更，定时运行会跳过。

本清单用于发布前复核。每项记录通过、不通过或备注，失败项附上脱敏日志或截图。

## 构建前

- 确认 `dev` 与 `main` 的合并无冲突，且发版 PR 的目标是 `main`。
- 确认 `superagent/package.json`、`app/package.json` 及两个 lock 文件版本一致；应用 ID 为 `io.github.icefireicer.ds-superagent`，产品包为 `ds-superagent`。
- 使用 Node.js 24。测试和打包使用临时 DSH、工作区及数据目录，不指向个人 DSH 或桌面应用的常用数据。
- 自动化检查只用 mock 凭据。日志和制品不得包含真实密钥、令牌、Cookie、租户资料或用户路径。

## 更新日志

- 核对发版 PR 的 Changelog 覆盖上次正式版以来的变化。对照 Actions 摘要中的来源提交检查中英文条目、重大变更、空分类和重复项，排除纯测试、打包检查和 CI 维护。
- 需要调整时，直接编辑标记之间的文字。遇到降级时核对摘要中的原因、基础条目和版本对比链接。配置说明见[双语更新日志](ci.zh.md#配置双语更新日志)。
- 发布后核对 GitHub Release 正文与发版 PR 或人工编辑过的草稿一致。发布基准发生变化时，核对重新计算的版本范围。

## 自动化与核心流程

- release validation 的完整 Server 矩阵、PTY、桌面 profile、移动端检查和所有平台打包 job 通过。
- validation record 的 commit SHA 与发版 PR head 一致，所有 job 结论为 success。
- 构建并检查唯一的 `ds-superagent` 包；确认 `dsh/client.js` 与 `dsh/office.js` 和源码生成结果一致。
- 使用临时数据启动产品 profile，验证 Main 可创建工作、Router 可分派、Worker 可返回可核验结果。
- 验证原生 Session 写入被拒绝；等待或停止的工作不会显示为已完成；缺少模型、目录或权限时提供明确的修复入口。
- 验证数据隔离和迁移检查不会修改个人 DSH 文件、旧版产品资料或用户选择的目录。

## 桌面交互

| 检查 | 预期 | 结果 |
| --- | --- | --- |
| 拖动标题栏空白处、双击最大化/还原；操作最小化、最大化和关闭 | 窗口操作正常；抽屉、详情面板和浏览器面板不遮挡标题栏按钮 | |
| 将窗口缩至约 900 px 或使用系统分屏 | 侧栏、标题、按钮、输入区不重叠；收起侧栏后可以重新打开 | |
| Windows 显示缩放设为 125% 和 150% | 文字、图标清晰且位置正确；控件和内容没有裁切 | |
| 切换浅色与深色主题 | 文字、图标、窗口按钮和面板均可辨认；系统窗口装饰与页面协调 | |
| 在输入框按 `Enter`、`Shift+Enter`，并用中文输入法组词后按 `Enter` | 前两者分别发送和换行；输入法确认候选字时不会提前发送 | |
| 使用 `Esc`、复制和粘贴 | 对话框、菜单和抽屉可关闭；对话和输入框内复制粘贴可用 | |

## 平台安装包

- **Windows：** 以当前用户安装并首次启动；验证单一 `ds-superagent` profile、Main 工作流程、原位升级和卸载。升级保留产品数据，卸载不删除产品数据或旧版资料。
- **macOS：** 在匹配架构的机器上分别打开 arm64 与 x64 zip，验证首次启动和 Main 工作流程。
- **Linux：** 安装并卸载 deb；在临时副本上运行 AppImage 并验证更新；检查 `ds-superagent` 命令和桌面入口。
- 所有平台确认应用不自动导入或修改个人 DSH 数据及旧版产品文件。

## 外部环境证据

- 仅在属于本次发布范围时记录真实模型、托管 PostgreSQL、远端设备和外部信道的结果，并标明环境、提交及复现步骤。
- 在 Release PR 中列出提交、工作流运行、平台 job、测试摘要和未覆盖的环境验收项。Mock 或本地结果不能代替真实环境证据。
