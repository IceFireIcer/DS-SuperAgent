const copy = {
  'Follow-up summary': ['跟进摘要', '跟進摘要'],
  'Follow-up history unavailable.': ['跟进记录暂不可用。', '跟進記錄暫時無法使用。'],
  'Latest run': ['最近一次运行', '最近一次執行'],
  'Next check': ['下次检查', '下次檢查'],
  'Next matching event': ['下次匹配事件', '下次符合事件'],
  'Not triggered yet': ['尚未触发', '尚未觸發'],
  'Time unavailable': ['时间暂不可确认', '時間暫時無法確認'],
  'Waiting for budget': ['等待预算', '等待預算'],
  'View rule': ['查看规则', '檢視規則'],
  'Pause future checks': ['暂停后续检查', '暫停後續檢查'],
  'Resume future checks': ['恢复后续检查', '恢復後續檢查'],
  'Stop this run': ['停止本次运行', '停止本次執行'],
  'Confirm pause': ['确认暂停', '確認暫停'],
  'Confirm resume': ['确认恢复', '確認恢復'],
  'Confirm disable': ['确认停用', '確認停用'],
  'Confirm enable': ['确认启用', '確認啟用'],
  'Source unavailable. Check the rule before resuming.': ['来源不可用，恢复前请检查规则。', '來源無法使用，恢復前請檢查規則。'],
  'This run cannot be stopped in its current state.': ['本次运行的当前状态不支持停止。', '本次執行的目前狀態不支援停止。'],
  'Saving creates a new rule set. Active preparations and reviews across all rules expire. Linked work may stop.': [
    '保存将更新整组规则。所有规则下在途的准备和待审结果会失效，关联工作可能停止。',
    '儲存後會更新整組規則。所有規則下進行中的準備與待審結果會失效，關聯工作可能停止。',
  ],
  'Stop this preparation and request cancellation of its linked work. Future triggers stay enabled by the current rule.': [
    '停止本次准备并请求取消关联工作。后续触发仍按现有规则执行。', '停止本次準備並請求取消關聯工作。後續觸發仍依現有規則執行。',
  ],
  'Pause all event rules. Active and queued preparations are cancelled. Linked work may stop.': [
    '暂停全部事件规则。系统会取消进行中及排队的准备，关联工作可能停止。', '暫停全部事件規則。系統會取消進行中與排隊的準備，關聯工作可能停止。',
  ],
  'New matching events can trigger enabled rules. Stopped runs stay stopped.': [
    '新匹配的事件可触发已启用的规则。已停止的运行仍会保持停止。', '新符合的事件可觸發已啟用的規則。已停止的執行會維持停止。',
  ],
  'Pause all future deliveries from this source. Existing work continues. Pending reviews may expire.': [
    '暂停此来源后续的全部投递。现有工作继续进行，待审结果可能失效。', '暫停此來源後續的全部傳遞。現有工作繼續進行，待審結果可能失效。',
  ],
  'Resume all schedules from this source. The latest eligible delivery may run. Completed work is not repeated.': [
    '恢复此来源的全部日程。系统可能补投最近一次符合条件的任务，已完成的工作不会重复执行。',
    '恢復此來源的全部排程。系統可能補送最近一次符合條件的任務，已完成的工作不會重複執行。',
  ],
  'Follow-up changed elsewhere. Review its current state.': ['跟进已在其他位置变更，请核对当前状态。', '跟進已在其他位置變更，請核對目前狀態。'],
  'Follow-up updated.': ['跟进状态已更新。', '跟進狀態已更新。'],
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
