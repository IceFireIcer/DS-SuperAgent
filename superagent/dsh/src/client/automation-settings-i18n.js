const copy = {
  'Access changed. Reload to check your permissions.': ['访问权限已变化。请重新加载以核对权限。', '存取權限已變更。請重新載入以核對權限。'],
  'Changes apply to future deliveries from this source.': ['更改对该来源之后的投递生效。', '變更適用於此來源之後的傳遞。'],
  'Some pause or budget information is unavailable.': ['部分暂停或预算信息暂时无法读取。', '部分暫停或預算資訊暫時無法讀取。'],
  'Occurrence history unavailable.': ['暂时无法读取触发记录。', '暫時無法讀取觸發記錄。'],
  'Saved rules apply to new matching events.': ['保存后对新匹配的事件生效。', '儲存後對新符合的事件生效。'],
  'This rule changed. Reload and review the latest version before trying again.': [
    '规则已变更。请重新加载并核对最新版本后再试。', '規則已變更。請重新載入並核對最新版本後再試。',
  ],
  'Reload replaces this draft only.': ['重新加载只会替换这条规则的草稿。', '重新載入只會取代這條規則的草稿。'],
  'Inspection covers eligible tickets. A proposal takes effect on its ticket after approval and revalidation.': [
    '检查范围为符合条件的工单。建议获批并通过复核后，对对应工单生效。', '檢查範圍為符合條件的工單。建議獲准並通過複核後，對對應工單生效。',
  ],
  'Pending reservations: {count}': ['待结算的预留数：{count}', '待結算的預留數：{count}'],
  'Current budgets: {count} · Background checkpoints: {pending}': [
    '当前预算数：{count} · 后台检查点：{pending}', '目前預算數：{count} · 背景檢查點：{pending}',
  ],
}

export const automationSettingsZh = Object.fromEntries(Object.entries(copy).map(([key, [zh]]) => [key, zh]))
export const automationSettingsZhTW = Object.fromEntries(Object.entries(copy).map(([key, [, zhTW]]) => [key, zhTW]))
