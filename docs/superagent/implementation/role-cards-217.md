# #217：Router 总览与完整只读验收

- 父规格：[#213 侧栏角色卡与只读 Router/Worker 上下文](https://github.com/IceFireIcer/DS-SuperAgent/issues/213)。
- 本票：[#217](https://github.com/IceFireIcer/DS-SuperAgent/issues/217)。

## 范围

- 一个 Instance 始终只有一张 Router 卡片；多个 WorkBrief 汇总到同一份 Router 总览。
- 总览列出当前与最近 WorkBrief，显示汇总状态、单项摘要和下一步；打开一项后读取该
  WorkBrief 的 Router 观察，返回时回到总览。
- Router 总览与 Router/Worker 观察页保持只读：没有 composer、停止、回答、重试、审批或
  工具重放，也不产生写请求。
- 覆盖 Main → Router → Worker → Main 的切换、草稿与焦点保留、宽窄侧栏和中文角色名。

## 实现

- `projectRouterOverview()` 在客户端把 `observe-list` 的 Router 项与 Main 的持久
  WorkBrief/Work 事实按 `workBriefId` 合并；同项优先显示最新 Router 观察，缺失观察的
  WorkBrief 仍可从持久 Works 出现。
- 新增 `RouterOverview` 只读界面：汇总 Router 状态、路由中/已接单/总数，以及每个
  WorkBrief 的标题、状态、摘要和下一步。单项按钮保留键盘焦点语义，窄窗下标题换行。
- Router 卡片点击改为打开总览；选中单项只调用该 WorkBrief 的 `observe-read`，返回按钮
  回到总览。Activity 仍保留完整搜索和分页入口。
- 原生 Session 的 Activity 面板识别总览返回路径；没有新增服务端投影、写接口或 DSH 修改。
- UI 标准、R4 三层方案、#135 的 dock 放置修订和实现索引同步。

## 验证

- `product-observation-state`：Router 总览按 WorkBrief 合并、当前项排序、缺失观察回退、
  多 Work 项聚合与跨 WorkBrief 隔离，**16/16**。
- `product-role-cards`：多 WorkBrief 单卡、总览单项读取、返回总览、宽窄侧栏、
  Main → Router → Worker → Main 草稿/焦点保留、只读请求边界，**13/13**。
- `roles`、`i18n` 定向回归通过；中文角色名仍固定为 `Main`、`Router`、`Worker`。
- `npm run typecheck`、`npm run build`、`npm run lint` 通过；生成的 `client.js` 与源码一致；
  UI 边界检查在明确授权下通过。
- 串行全量客户端测试：269 项，266 通过、1 跳过、2 失败。失败仍是既有
  `product-work-directory` 首帧查询和 `product-logo.js` 颜色债务，与本票无关。

## 边界

- 不提供共享 Router Session transcript、prompt、steer、重试、审批或工具重放。
- 不新增 Router 聚合读模型；角色卡和总览使用已确认的最近观察页加持久 Works，完整历史
  继续由 Activity 分页提供。
- 未运行真实桌面安装包或真实模型验收；本票完成客户端行为、文档和仓库检查。
