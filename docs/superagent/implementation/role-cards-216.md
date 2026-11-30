# #216：Worker 历史、实时状态与代次合并

- 父规格：[#213 侧栏角色卡与只读 Router/Worker 上下文](https://github.com/IceFireIcer/DS-SuperAgent/issues/213)。
- 本票：[#216](https://github.com/IceFireIcer/DS-SuperAgent/issues/216)。

## 范围

- Worker 卡片继续以 Ticket 为稳定身份；同一 Ticket 的刷新、重试、换代和迟到事实只更新原卡片。
- 进行中的 Worker 留在活动区；完成、失败或停止的 Worker 进入默认折叠的“已结束”组。
- 历史按最近结束时间倒序并限制为 20 项；Activity 继续使用完整的观察流和分页，不受侧栏上限影响。
- 选中 Worker 在任务结束后继续可读；当前代次更新详情，旧代次保留在详情中并明确标记为历史。
- 状态仍用文字表示，减少动态效果下不依赖颜色或动画。

## 实现

- `projectRoleCards()` 现在返回 `{ active, history }`：活动 Worker 按首次出现时间稳定排序，历史按
  `updatedAt` 倒序并夹到 `ROLE_CARD_HISTORY_LIMIT = 20`。
- Worker 仍按 `worker:<ticketId>` 合并；每张卡片保留最新代次的观察项和持久 Ticket 身份。
- `RoleCards` 增加原生 `<details>` 历史组，默认折叠；选中历史卡片时自动展开，并支持窄侧栏与
  键盘打开。
- Activity 与角色卡继续使用独立观察流；Activity 搜索、分页或结束状态不会截断角色卡历史，也不会
  删除当前选中项。

## 验证

- `product-role-cards`：完成/失败/停止 Worker 移入历史、选中项保持可读、默认折叠、历史夹持、
  Activity 完整结果、结束时间排序、旧代次切换和既有只读边界，**12/12**。
- `product-observation-state`：Router 单例、Worker 按 Ticket 合并、活动/等待/历史事实、
  历史夹持与结束时间排序、代次更新稳定排序，**13/13**。
- `product-shell`、`product-work-view`、`work-feedback`、`roles`、`i18n` 定向回归通过。
- `npm run typecheck`、`npm run build`、`npm run lint` 通过；生成的 `client.js` 与源码一致。
- 串行全量客户端测试：265 项，262 通过、1 跳过、2 失败。失败仍是既有
  `product-work-directory` 首帧查询和 `product-logo.js` 颜色债务，与本票无关。

## 边界

- Router 总览与完整只读验收仍属于 #217。
- 不新增写接口，不修改 DSH，不把历史组变成新的工作控制面。
