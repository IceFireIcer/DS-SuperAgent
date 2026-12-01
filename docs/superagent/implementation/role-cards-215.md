# #215：侧栏角色卡自动出现并打开只读观察视图

- 父规格：[#213 侧栏角色卡与只读 Router/Worker 上下文](https://github.com/IceFireIcer/DS-SuperAgent/issues/213)。
- 本票：[#215](https://github.com/IceFireIcer/DS-SuperAgent/issues/215)。

## 范围

- Main 卡片保持固定；持久 Router 事实出现后显示一张 Router 卡片；真实 Worker Ticket/Assignment
  出现后按 Ticket 显示活动 Worker 卡片。
- 同一 Ticket 的多个观察代次只更新原卡片，不重复建卡；完成或停止的 Worker 暂不留在活动卡片区，
  完整历史仍由 Activity 读取。
- 新卡片自动插入，不切页、不滚动、不抢焦点；卡片显示角色名、工作标题和状态，未读有轻量圆点。
- 点击 Main 返回原主对话并恢复草稿、附件、滚动位置和输入焦点；点击 Router/Worker 打开已有只读
  观察视图，不出现 composer，也不产生停止、重试、回答或工具重放请求。
- 宽侧栏使用文本卡片，窄侧栏保留同尺寸入口和键盘可达的按钮。

## 实现

- `product-state.js` 新增 `projectRoleCards()` 与 `roleCardIdForObservation()`：Router 单例，
  Worker 以 `worker:<ticketId>` 为稳定身份，按最新 `updatedAt` 合并代次，活动状态来自
  `observe-list` 与 `work-members`。
- 新增 `role-cards.js` 和 `ROLE_CARDS_CSS`，角色卡复用固定角色名与 `BotMark`；未读状态保留在
  当前侧栏实例内，不写入业务状态。
- `product-shell.js` 在 Main 与 Activity 之间插入执行过程卡片；卡片命中只改变产品阅读视图，
  不改变 Main Session、输入草稿或附件。
- `product.js` 统一 `openObservation()`/`openActivity()`，Router/Worker 卡片与 Activity 使用同一
  只读读取链；修复无 generation 的 Router 观察读取比较，避免 Router 详情回退成 Worker。
- Main 返回增加焦点恢复和滚动位置记忆；活动卡片不参与自动导航。

## 验证

- `product-role-cards`：Router/Worker 出现、同 Ticket 去重、点击只读、Main 草稿/附件/滚动/焦点恢复、
  新卡不跳转、窄侧栏、Activity 搜索与分页、Router 回退补读、仅有活动 Assignment 时的按需补读，**8/8**。
- `product-observation-state`：Router 单例、Worker 按 Ticket 合并、完成 Worker 不进入活动卡片，
  以及观察页未到时的活动/等待成员卡，**8/8**。
- `product-shell`、`product-work-view`、`work-feedback`、`roles`、`i18n`：**10/10**。
- `npm run typecheck`、`npm run build`、`npm run lint` 通过；生成的 `client.js` 与源码一致。
- 串行全量客户端测试：255 项，252 通过、1 跳过、2 失败。失败仍是既有
  `product-work-directory` 首帧查询和 `product-logo.js` 颜色债务，与本票无关。

## 边界

- Worker 历史分组、完成/停止卡片保留、代次历史入口属于 #216。
- Router 总览与完整只读验收属于 #217。
- 不新增写接口，不修改 DSH，不把角色卡变成第二个聊天或工作控制面。
