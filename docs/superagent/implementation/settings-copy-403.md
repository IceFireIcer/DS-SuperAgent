# 设置中心逐组核对（#403）

Windows、Node 24.22.3。通过现有产品挂载夹具和设置组件测试操作界面，使用模拟目录与响应。表内测试名对应 `superagent/dsh/test/<名称>.test.js`。Desktop、Web 实窗对照图与真实 Host 请求归属随 #404 汇总。

| 分组 | 精简位置与保留信息 | 定向验证 |
| --- | --- | --- |
| 通用与账户 | 概览合并 DeepSeek 登录状态，突出 Main 当前模型。目录统计及 Router、Worker 放入模型详情，失效状态提供处理入口。保留默认文件夹、外观和登录入口。 | account-settings、appearance、product-settings-navigation 覆盖加载、空目录、部分失败、重试、权限裁剪、文件夹切换与返回焦点。 |
| 模型与供应商 | 辅助模型展开后只提示一次 Main 缺失，保留选择入口、数据范围与检查费用。供应商列表与 API Key 目的地见 #400。 | auxiliary-models 覆盖只读、禁用、模型来源、菜单焦点与保存。 |
| 角色 | 移除公共页脚里的生效机制和重复角色列表，已保存模型从概览查看，卡片内编辑见 #399。 | settings-shell、product-settings-navigation 从搜索进入，验证草稿保护、保存、回读与焦点。 |
| 技能和工具 | 能力列表和浏览器插件直接反映保存结果，移除常驻成功提示。保留工具审批、执行绑定与浏览器逐项授权。 | capability-settings、product-browser-settings 覆盖冲突、批准、绑定、编辑后焦点和权限限制。 |
| 工作空间与设备 | 执行策略去掉常驻保存成功提示，保留不可用目录、设备撤销确认、凭据清理失败及重试。 | product-workspaces、device-settings、product-execution 覆盖目录、设备权限、执行策略、配对与撤销。 |
| 连接与消息 | OAuth 回调地址在配置时显示，凭据导入去掉重复字段和选择提示。保留私有仓库影响、授权状态与邮箱回复确认。 | connector-settings、product-connector-settings 覆盖配置、禁用、授权、只读、撤权和发送前确认。 |
| 自动化与监督 | 事件分类直接显示来源和规则，移除版本标签，编辑时说明生效范围。定时和监督保留触发条件、预算及执行状态。 | automation-settings 覆盖定时结果跳转、来源冲突重载及只读操作限制。 |
| 记忆与上下文 | 检索范围、调用机制和只读阈值按需展开。保留当前读者、工作授权和撤销影响、当前回合观测及读取失败。 | product-memory 覆盖权限回收、证据、修订、检索说明与上下文详情。 |
| 权限与隐私 | 移除公共说明，编辑时展示授权优先级及高风险限制，字段示例可展开。保留规则范围、撤销与删除确认。 | operation-policy 覆盖禁用、保存、拒绝、复用、撤销和停止确认。 |
| 用量与预算 | 统计口径与读取上限移到详情，保留数据缺口、实际及估算费用和未知价格。预算修改影响在保存前展示。 | product-operations、usage-budgets、automation-settings 覆盖费用筛选、限额、预留、离开保存与丢弃。 |
| 高级与关于 | 反馈页合并诊断标题，版本放入摘要预览，保留复制、下载和错误提示。状态页保留更新、备份恢复和重置影响，关于页保留版本。 | settings-feedback、product-operations 覆盖脱敏、复制失败、恢复确认与重置失败。 |

settings-shell 覆盖 11 组 33 个导航落点、中英文关键词与深链，product-settings-components 和 i18n 覆盖字段关联和翻译。
