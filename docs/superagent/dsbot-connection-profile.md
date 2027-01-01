# DS-Bot 0.4.14 移植前对照与 Profile 检查

[#575](https://github.com/IceFireIcer/DS-SuperAgent/issues/575) 以 DS SuperAgent 的 `4a497ef2` 为基线，核对 [DS-Bot 的 473d9381a](https://github.com/Fei-Craft/DS-Bot/tree/473d9381a4c32d4b1a3bec792da1d54aae2a21b5)。表中缺口描述移植前的状态。后续交付见 [#574](https://github.com/IceFireIcer/DS-SuperAgent/issues/574) 的子票。

## DSH 0.3.0-rc.1 的装配边界

在已安装依赖、已构建的桌面项目根运行 `node app/scripts/check-superagent-profile.mjs`。现有 `app/test/superagent-profile.test.mjs` 的首个用例也会执行该检查。脚本使用独立的临时 Profile、回环地址和受控上游。公开入口为 `@deepseek-ai/dsh/profile-boot` 的 `runProfile`，卸载沿用 Profile 的关闭流程。

| 检查 | 通过条件与实际观察 | 对应子票 |
| --- | --- | --- |
| MCP | 通过 `ctx.plugin(@deepseek-ai/dsh-mcp-client)` 挂两个 Streamable HTTP 服务。`ctx.tools.get` 同时读到两个独立的 `probe`。第一个 Fiber 释放后仍能读到第二个，第二个释放后两个都消失。 | #587–#592 |
| 配置与套餐 | 通过 `ctx.credentials` 和 `ctx.settings.describe/mutate` 将实际 ChatGPT 本机中继临时注册为 Responses 提供方。读回端点和模型，退出后检查提供方与凭据均已移除。两套套餐使用相同的 DSH 协议。 | #578–#580、#583、#584 |
| 取消 | `ctx.llm.stream` 到达中继后发出取消，受控上游收到 abort，DSH 返回 `finish.reason.kind = aborted`。 | #581、#585、#586 |

在 Windows 和 Node 25.4.0 下，以上检查已通过原生 Cordis Context、内存设置和 DSH pi-ai 插件。完整 Profile 的文件持久化由远端 Desktop app profile 作业复验。成功时检查脚本打印 `Verified independent MCP mounts and a cancellable Responses relay through the product profile settings.`。真实订阅登录、系统安全存储与外部服务权限另由相应子票核验。

## 旧配置升级与中断重试

在已构建的 `superagent/` 下运行 `node --test test/connection-upgrade.test.mjs`。#577 的样本位于 `test/fixtures/connection-upgrade.mjs`，固定上述基线的单账号配对、GitHub 仓库和飞书租户授权、邮箱规则和已发送回执、旧网关与角色引用。API 凭据仅在样本的内存记录中生成和解析。

Windows 定向回归中，两个并发打开请求返回同一 Main。Host 重启保留了两条消息、原邮箱和规则、原回执及来源授权。两次请求均通过原模型抵达本地 Messages 端点。新增服务的授权列表均为空。

第二个用例让测试库拒绝首次账号更新，待接收器进入重试后关闭 Host，解除故障再启动。旧游标之前的事件和未绑定群的事件都没有触发回复。原私聊收到一次回复，再次启动时仍有唯一配对及同一份回执。

## 连接 → 连接器

对应上游 `ds-bot/src/client/connectors-page.js` 与 `ds-bot/src/host/connectors/catalog.js`。原有 `product-connectors` 负责 GitHub、飞书来源与邮箱，部署配置的 MCP 可由 Worker 调用。下表中的“补”指缺少按服务添加、连接和授权的设置入口。每项从指定认证进入，检查列出的工具或操作，撤销后复验不可调用。测试清单见 #611。

| 类别 | 服务和上游 ID | 基线与缺口 | 认证与操作核验 |
| --- | --- | --- | --- |
| 开发 | GitHub · github | 已有 OAuth、导入、仓库监听，补设备码与 MCP | 设备码或手动凭据，分别查公开和私有仓库 |
| 开发 | Sentry · sentry | 补 | OAuth，读取项目错误 |
| 开发 | Cloudflare · cloudflare | 补 | OAuth，列出 Workers 资源 |
| 开发 | Vercel · vercel | 补 | OAuth，查询部署 |
| 开发 | Netlify · netlify | 补 | OAuth，列出站点 |
| 开发 | Postman · postman | 补 | OAuth，读取集合 |
| 文档 | Notion · notion | 补 | OAuth，检索页面 |
| 文档 | Dropbox · dropbox | 补 | OAuth，列出文件 |
| 文档 | Box · box | 补 | OAuth，检索文件夹 |
| 文档 | DeepWiki · deepwiki | 补 | 免登录，查询仓库文档 |
| 文档 | Context7 · context7 | 补 | 免登录，检索库文档 |
| 文档 | Microsoft Learn · mslearn | 补 | 免登录，检索产品文档 |
| 文档 | Cloudflare Docs · cloudflare-docs | 补 | 免登录，查询文档 |
| 工作 | Linear · linear | 补 | OAuth，查询任务 |
| 工作 | Atlassian · atlassian | 补 | OAuth，检索 Jira 工单 |
| 工作 | Intercom · intercom | 补 | OAuth，检索对话 |
| 工作 | monday.com · monday | 补 | OAuth，读取看板 |
| 工作 | Zapier · zapier | 补 | OAuth，列出应用动作 |
| 工作 | ClickUp · clickup | 补 | OAuth，读取任务 |
| 工作 | Todoist · todoist | 补 | OAuth，读取项目 |
| 工作 | Attio · attio | 补 | OAuth，检索客户记录 |
| 工作 | Asana · asana | 补 | OAuth，查看工作区 |
| 工作 | HubSpot · hubspot | 补 | OAuth，读取联系人 |
| 工作 | Slack · slack | 补 | 自建应用 OAuth，检索频道，独立于 IM |
| 设计 | Figma · figma | 补 | OAuth，读取设计文件 |
| 设计 | Canva · canva | 补 | OAuth，查找设计 |
| 设计 | Webflow · webflow | 补 | OAuth，读取 CMS 条目 |
| 设计 | Wix · wix | 补 | OAuth，查询站点 |
| 设计 | Miro · miro | 补 | OAuth，查询画板 |
| 数据 | Supabase · supabase | 补 | OAuth，列出项目 |
| 数据 | Neon · neon | 补 | OAuth，列出数据库分支 |
| 数据 | Airtable · airtable | 补 | OAuth，列出数据表 |
| 数据 | Hugging Face · huggingface | 补 | 免登录，查询模型 |
| 商业 | Stripe · stripe | 补 | OAuth，查询发票 |
| 商业 | PayPal · paypal | 补 | OAuth，查询订单 |
| 商业 | Square · square | 补 | OAuth，查询目录 |
| 搜索 | Exa · exa | 补 | 免登录，搜索网页 |
| 搜索 | 高德地图 · amap | 补 | 查询参数密钥，检索地点 |
| 搜索 | X · x | 补，见上游 `connectors/x/` | Grok CLI、只读 API、用户 OAuth 依次查帖与校验写权限 |
| 邮箱 | Mailbox · mail | 已有 IMAP、SMTP 和规则，补 `connectors/mail/` 的预设、Gmail 和线程操作 | 密码或 OAuth，查信、下载附件、确认发送 |

飞书既有来源随 #590 复核。自定义远程和 stdio 连接器、Claude Desktop、Cursor、VS Code 的导入由 #591、#592 复核。跨工作区、群单独授权与申请卡分别见 #588、#593。

## 连接 → IM

上游入口是 `ds-bot/src/client/im-page.js`，适配器位于 `ds-bot/src/host/im/platforms/`。原有 `im-accounts` 每平台一个账号、一条私聊配对。每个平台都应复核双账号隔离、重连、个人配对、原聊天收发和撤销。群聊再核对两位发起人的审批归属与消息去重，见 #599–#604、#612。

| 平台与上游文件 | 基线 | 待接入及验证 |
| --- | --- | --- |
| 飞书 / Lark · feishu.js | 国内域名，私聊轮询与独立来源监听 | 长连接、国际域名、双入口去重、线程和问题卡 |
| 微信 · weixin.js | wechat 扫码、验证码、私聊轮询 | 旧标识升级、媒体、编号和回复时限，保持私聊范围 |
| 企业微信 · wecom.js | 机器人长连接 | 群提及、卡片回调及媒体 |
| 钉钉 · dingtalk.js | Stream 私聊文本 | 群提及、编号过期、群回复和媒体 |
| QQ · qq.js | 官方 C2C 文本 | 群提及、编号、分片、媒体与回复时限 |
| Telegram · telegram.js | 私聊长轮询 | Webhook 冲突、群提及、文件、按钮、恢复游标 |
| Discord · discord.js | Gateway 私聊文本 | 服务器频道授权、提及、交互和文件 |
| Slack · slack.js | Socket Mode 私聊文本 | 频道、提及、线程、附件与按钮 |

## 模型 → 供应商

入口对应上游 `ds-bot/src/client/providers-page.js`，目录对应 `ds-bot/src/host/provider-presets.js`。移植前支持 DSH 目录和自定义端点。用独立 `llm-pi-ai` 空配置调用 `listConfigurableProviders()` 返回 42 条，与下列 18 个预设 ID 的交集为空。逐行验证添加、重开和实际请求的模型、协议及地址，见 #578、#610。表中 Chat 为 OpenAI Chat Completions，Messages 为 Anthropic Messages。

| 待补预设 ID | 默认协议及端点 | 模型核验 |
| --- | --- | --- |
| modelgo | Chat · api.modelgo.ai/v1 | 远程目录，核对普通排序及无推广参数链接 |
| stepfun | Chat · api.stepfun.ai/v1 | step-5-preview |
| stepfun-cn | Chat · api.stepfun.com/v1 | step-5-preview |
| stepfun-plan | Chat · api.stepfun.ai/step_plan/v1 | step-5-preview |
| stepfun-plan-cn | Chat · api.stepfun.com/step_plan/v1 | step-5-preview |
| minimax-token-plan | Messages · api.minimax.io/anthropic | MiniMax-M3.1-Flash |
| minimax-token-plan-cn | Messages · api.minimaxi.com/anthropic | MiniMax-M3.1-Flash |
| zai-api | Chat · api.z.ai/api/paas/v4 | glm-5.3 |
| zai-api-cn | Chat · open.bigmodel.cn/api/paas/v4 | glm-5.3 |
| kimi-coding-global | Chat · api.kimi.ai/coding/v1 | k3.1-pro |
| qwen | Chat · dashscope-intl.aliyuncs.com/compatible-mode/v1 | qwen4-max-preview |
| qwen-cn | Chat · dashscope.aliyuncs.com/compatible-mode/v1 | qwen4-max-preview |
| volcengine-cn | Chat · ark.cn-beijing.volces.com/api/v3 | doubao-seed-2.1-pro |
| volcengine-coding-cn | Chat · ark.cn-beijing.volces.com/api/coding/v3 | ark-code-latest |
| byteplus | Chat · ark.ap-southeast.bytepluses.com/api/v3 | dola-seed-2.0-pro |
| byteplus-coding | Chat · ark.ap-southeast.bytepluses.com/api/coding/v3 | ark-code-latest |
| siliconflow | Chat · api.siliconflow.com/v1 | 远程目录 |
| siliconflow-cn | Chat · api.siliconflow.cn/v1 | 远程目录 |

| 待补套餐 | 上游来源 | 入口及验证 |
| --- | --- | --- |
| ChatGPT Plan | `app/src/chatgpt-*.mjs`、`ds-bot/src/host/chatgpt.js` | 供应商页桌面登录，核对模型发现、Responses 中继、续期和退出，见 #583 |
| SpaceXSI Plan | `ds-bot/src/host/xai-plan*.js` | 供应商页设备码或浏览器登录，核对独立于 X 的授权、模型、刷新和退出，见 #584 |

## 许可

复用 DS Bot 代码与测试场景应在根目录及分发包 NOTICE 中保留 Apache-2.0 归属、版本和改动范围。上游 NOTICE 还列出 dsh-im 及平台 SDK、qrcode-generator、Context7 和 DeepSeek Harness 的 MIT 归属与 Simple Icons 16.36.0 的 CC0 来源，按实际使用的适配器和图标核对。
