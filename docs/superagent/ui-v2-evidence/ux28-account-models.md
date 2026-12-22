# 账号首用与角色模型跨端验收（#404）

Windows，Node 24.22.3，Electron 44.11.5 和 Edge。两端各用一个隔离的产品 Profile、临时授权目录、真实 Host 与 DSH 公开登录入口，平台登录和推理端点由回环服务模拟。Desktop 从应用入口启动，Web 通过 profile-boot 启动。首次使用和重启共用各自的 Profile。桌面两次正常退出，退出码均为 0。

本轮通过了下表的模拟认证、模型请求和交互检查。真实 DeepSeek 账号登录待授权交互环境复核。无障碍检查覆盖控件的名称、角色、选中状态和键盘焦点，系统读屏软件的实际朗读待人工复核。Windows 本机嵌入式 PostgreSQL 启动受阻，跳过角色外观历史和预设持久化两个用例。

## #396 的九组验收

| 项目 | 已验证的行为 | 证据 |
| --- | --- | --- |
| 账号首用 #397 | Web 从主对话、Desktop 从已打开的服务商页登录。官方 API 未配置时出现两个账号模型，手选一次，原草稿发送一次并收到一条回复。Router 分派，Worker 读取文件后交付。 | [选项](ux28-desktop-choice.png) · [回复](ux28-web-reply.png) · [交付](ux28-desktop-delegation.png) |
| 认证隔离 #397 #400 | 按供应商和模型共同选择。三条实际请求路径分别校验凭据归属。组件回归覆盖纯 API Key、保留可用 Main、取消、缺少登录入口、过期、空目录、读取失败和重试。 | [同名模型](ux28-web-routes.png) · [登录与恢复测试](../../../superagent/dsh/test/product-model-onboarding.test.js) · [目录测试](../../../superagent/test/product-providers.test.mjs) |
| 跟随与独立 #398 | Host 覆盖两者跟随、单独固定 Router 或 Worker、两者独立、独立选择同款、恢复跟随、思考强度与在途版本。两端均保存并重启核对角色来源和有效模型。 | [Host 角色与委托](../../../superagent/test/role-settings.test.mjs) · [角色详情](../../../superagent/dsh/test/role-settings.test.js) |
| 升级与并发 #397 #398 #399 | 实例默认值可被首次选择替换。旧配置中已选或来源不明的有效模型保持独立。覆盖预设、来源变更、跨窗口合并、乱序返回和已写入后的只读重试。 | [旧配置](../../../superagent/test/config.test.mjs) · [草稿冲突](../../../superagent/dsh/test/product-role-draft.test.js) · [预设](../../../superagent/dsh/test/product-presets.test.js) |
| 主对话 #401 | 两端在 1000、1120、1440 px 下配置和选模各只有一个入口，左边缘与输入框相差小于 2 px。回读就绪后入口消失，焦点和原稿恢复。挂载测试覆盖附件、历史错误去重、独立角色故障和远程只读。 | [配置前](ux28-desktop-setup.png) · [原稿](ux28-desktop-draft.png) · [远程视图](../../../superagent/dsh/test/product-remote-wait.test.js) · [打包路径探针](../../../app/scripts/check-packed-p0.mjs) |
| 鲸鱼动效 #402 | 同一窗口内验证两种明暗模式下的轨迹、留白、复用、设置往返、新建、输入中断与减少动效。组件回归覆盖原生和历史交接、后台暂停、附件、听写与安静模式。 | [连续帧](#同窗连续帧) · [空白页](../../../superagent/dsh/test/product-blank-state.test.js) · [听写](../../../superagent/dsh/test/product-main-voice.test.js) |
| 角色与服务商 #399 #400 | 三张卡片可直接选模，窄窗按顺序纵向排列。服务商默认收起，账号排首位。错误定位、未保存编辑和凭据提交前的目的地见组件测试。 | [账号选模](ux28-desktop-account.png) · [提交前](ux28-desktop-destination.png) · [服务商回归](../../../superagent/dsh/test/provider-settings.test.js) |
| 全部设置 #403 | 两端在 1000 px 分别以中英文遍历 11 组，用键盘搜索并跳转到角色，修改语言、主题、明暗和模型。加载、禁用、只读、失败、保存及危险操作确认按组抽查。 | [逐组记录](../implementation/settings-copy-403.md) · [外观旧版](ux11-appearance-en-1000.png) · [本轮](ux28-web-appearance.png) |
| 跨端 #404 | 两端各跑下表 8 组组合，覆盖 3 个宽度、4 套主题的浅深两种模式及中英文。生成客户端一致性、UI 边界和定向检查通过。 | [登录与请求探针](../../../app/scripts/check-account-models.mjs) · [布局探针](../../../app/scripts/check-ux28-layout.mjs) · [实现版本 Daily CI](https://github.com/IceFireIcer/DS-SuperAgent/actions/runs/51056835758) |

## 请求与版本

1. 初始版本 1 的三个角色均指向 `deepseek-official/deepseek-flash`，Router、Worker 跟随 Main。官方 API 没有密钥。模拟登录返回 `deepseek-account/deepseek-flash` 和 `deepseek-account/deepseek-v4-pro`。选 Flash 后版本升至 2，三者均使用账号 Flash。原稿 `Check the original Main draft.` 与回复 `Main received the original draft.` 在历史中各出现一次。
2. 发送 `Delegate a check of the sum in total.txt.` 后，Main 调用 `delegate_work`，Router 建立计划并调用 `assign_worker`，Worker 通过 `read_file` 读到 `6 + 7 = 13` 后调用 `report_ready`。Router 记录更新并交付。回执为 `accepted`，结果为 `success`，三个角色健康状态均为 `configured`。这一段所有请求都使用账号 Flash。
3. 从服务商页选择账号 Pro，固定 Router 为账号 Flash，Worker 跟随 Main 使用 Pro。保存为版本 3，新消息实际请求账号 Pro。重启后逐项比对版本及三份角色配置。接着先选官方 Flash，再选择自定义 Flash 并恢复 Router 跟随。每次保存都核对健康、发送新消息并确认回复。
4. 在单独的 Host 委托用例中，Worker 运行期间将 Main 从 `mock/first` 改成 `mock/next`。该 Worker 的后续调用仍用旧配置版本。下一次委托的 Main、Router、Worker 都请求 `mock/next`，两个工作均交付成功。

| 服务商 | 实际模型请求路径前缀 | 模拟服务端核对 |
| --- | --- | --- |
| deepseek-account | /anthropic/ | 只收到账号授权，Flash、Pro 均收到回复 |
| deepseek-official | /official/ | 只收到官方模拟密钥，模型为 deepseek-flash |
| fixture-local | /custom/ | 只收到自定义模拟密钥，模型为 deepseek-flash |

每次运行随机生成三份独立凭据。检查捕获的控制台输出、桌面诊断、截图前的可见文字与输入值，以及退出前的浏览器本地和会话存储，均未匹配这些值。截图遮盖目录路径。官方与自定义路径显示协议和目的地，DSH 只公开端点的内置服务商将协议标作「服务商默认」，旁边显示脱敏端点。

## Desktop 与 Web 实测矩阵

每行在两端均运行。每次检查 3 张卡片、折叠服务商、账号展开、当前选择、菜单边界、方向键、Home、End、Esc、Tab 和焦点返回。87 字符的模型标签均换行，并保留完整的无障碍名称。配置及选模通过 Enter 操作。

| 主题 | 模式 | CSS px | 语言 | 卡片 | 操作菜单 | 代表截图 |
| --- | --- | --- | --- | --- | --- | --- |
| DeepSeek | 浅 | 1440 × 900 | 英 | 三列 | Main | [桌面角色](ux28-desktop-1440-en-deepseek-light-roles.png) · [折叠列表](ux28-desktop-1440-en-deepseek-light-providers.png) |
| DeepSeek | 深 | 1000 × 800 | 中 | 纵向 | Worker | [长标签](ux28-desktop-1000-zh-deepseek-dark-menu.png) |
| Mono | 浅 | 1120 × 800 | 中 | 纵向 | Worker | [服务商旧版](ux11-providers-zh-1120.png) · [本轮 Web](ux28-web-1120-zh-mono-light-providers.png) |
| Mono | 深 | 1440 × 900 | 英 | 三列 | Router | 两端探针通过 |
| Paper | 浅 | 1000 × 800 | 英 | 纵向 | Router | [窄窗 Web](ux28-web-1000-en-paper-light-roles.png) |
| Paper | 深 | 1120 × 800 | 中 | 纵向 | Main | 两端探针通过 |
| Moonlight | 浅 | 1440 × 900 | 中 | 三列 | Main | [角色旧版](appearance-roles.png) · [本轮 Web](ux28-web-1440-zh-moonlight-light-roles.png) |
| Moonlight | 深 | 1120 × 800 | 英 | 纵向 | Worker | 两端探针通过 |

## 同窗连续帧

两端使用真实播放进度，分别在 21%、50%、74% 暂停采样，随后恢复到动画结束。比较前后输入框、顶栏边界，确认位置一致。以下取自同一个桌面窗口。新建与复用按实际对话标识区分。[旧版空白页](ux04-main-empty-1440.png) · [新建再次播放](ux28-desktop-ux26-next-rise.png)

| 模式 | 跃起 | 最高点 | 淡出 | 留白 | 复用同一空白对话 |
| --- | --- | --- | --- | --- | --- |
| 浅色 | [跃起](ux28-desktop-ux26-light-1-rise.png) | [最高点](ux28-desktop-ux26-light-2-apex.png) | [淡出](ux28-desktop-ux26-light-3-fade.png) | [留白](ux28-desktop-ux26-light-4-clear.png) | [复用](ux28-desktop-ux26-light-5-reused.png) |
| 深色 | [跃起](ux28-desktop-ux26-dark-1-rise.png) | [最高点](ux28-desktop-ux26-dark-2-apex.png) | [淡出](ux28-desktop-ux26-dark-3-fade.png) | [留白](ux28-desktop-ux26-dark-4-clear.png) | [复用](ux28-desktop-ux26-dark-5-reused.png) |

## 提交和复验

- Host、角色解析和历史版本覆盖 #397、#398、#400。[f41bcb5e](https://github.com/IceFireIcer/DS-SuperAgent/commit/f41bcb5e238a3e55c1515267316dc1e432933fc1)
- 客户端、设置和桌面操作路径覆盖 #397–#403。复核修正过期重试、并发来源合并、能力缓存、历史错误及发布合并预演。[5f09aeb2](https://github.com/IceFireIcer/DS-SuperAgent/commit/5f09aeb259ae75de2df2551ccb03d3226f799b6f) · [b422d395](https://github.com/IceFireIcer/DS-SuperAgent/commit/b422d395d9f0ae56dac964b7b55880a04456ded4) · [Daily CI 通过](https://github.com/IceFireIcer/DS-SuperAgent/actions/runs/51056835758)
- 客户端 35 个文件 289 项通过，Host 9 个文件 79 项通过、2 项跳过，桌面 Profile 3 个文件 21 项通过。发布合并预演定向用例通过。完成 typecheck、build、lint、生成客户端一致性与 UI 边界检查。
- 构建并同步本地产品包后，从仓库根目录用 Node 24 执行下列命令。设置 `SUPERAGENT_UI_EVIDENCE_DIR` 为已有截图目录即可留图，附加 `--routes` 可单独复验登录、委托、重启和模型路径。#404 的关闭记录关联验收脚本与截图提交及其远程 CI。[#404](https://github.com/IceFireIcer/DS-SuperAgent/issues/404)

```powershell
$env:PLAYWRIGHT_CHANNEL = 'msedge'
node app/scripts/check-account-models.mjs
node app/scripts/check-account-models.mjs --desktop
```
