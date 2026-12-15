import { DICTIONARY, t } from './i18n.js'
import { ROLE_IDS, roleName } from './roles.js'

export const SETTINGS_GROUPS = [
  { id: 'overview', label: 'Overview', icon: 'overview', pages: [
    { id: 'overview', label: 'Overview' },
  ] },
  { id: 'general', label: 'General', icon: 'general', pages: [
    { id: 'general', label: 'Default work folder' },
    { id: 'appearance', label: 'Appearance', advanced: true },
  ] },
  { id: 'models', label: 'Models and providers', shortLabel: 'Models', icon: 'models', pages: [
    { id: 'providers', label: 'Providers' },
    { id: 'auxiliary-models', label: 'Auxiliary models', advanced: true },
  ] },
  { id: 'roles', label: 'Roles', icon: 'roles', pages: [
    { id: 'roles', label: 'Roles' },
    { id: 'presets', label: 'Agent presets', advanced: true },
  ] },
  { id: 'tools', label: 'Skills and tools', icon: 'tools', pages: [
    { id: 'capabilities', label: 'Capability library' },
    { id: 'built-in-plugins', label: 'Built-in plugins', advanced: true },
    { id: 'browser', label: 'Browser', tabs: [
      { id: 'browser-resources', label: 'Browser resources', advanced: true },
      { id: 'browser-plugin', label: 'Browser plugin', advanced: true },
    ] },
    { id: 'computer', label: 'Computer control', advanced: true },
  ] },
  { id: 'workspaces', label: 'Workspaces', icon: 'workspaces', pages: [
    { id: 'workspaces', label: 'Workspaces' },
  ] },
  { id: 'remote', label: 'Remote environments', icon: 'remote', pages: [
    { id: 'execution', label: 'Execution policy' },
    { id: 'remote-clients', label: 'Remote clients', advanced: true },
  ] },
  { id: 'connect', label: 'Message channels', shortLabel: 'Connect', icon: 'connect', pages: [
    { id: 'connectors', label: 'Connectors' },
    { id: 'im', label: 'IM' },
    { id: 'phone', label: 'Phone', advanced: true },
  ] },
  { id: 'work', label: 'Automation', icon: 'work', pages: [
    { id: 'schedules', label: 'Scheduled tasks', tabs: [
      { id: 'calendar', label: 'Calendar' },
      { id: 'scheduled-tasks', label: 'Scheduled tasks' },
    ] },
    { id: 'execution-pauses', label: 'Execution pauses' },
    { id: 'source-classification', label: 'Event classification', advanced: true },
    { id: 'preparations', label: 'Proactive preparation', advanced: true },
    { id: 'supervision', label: 'Supervision', advanced: true },
  ] },
  { id: 'memory', label: 'Memory and context', icon: 'memory', pages: [
    { id: 'memory', label: 'Memory' },
  ] },
  { id: 'privacy', label: 'Permissions and privacy', icon: 'privacy', pages: [
    { id: 'operation-policy', label: 'Operation policies' },
    { id: 'secrets', label: 'Secrets', tabs: [
      { id: 'chat-secrets', label: 'Secrets' },
      { id: 'credential-resources', label: 'Credential resources' },
    ] },
  ] },
  { id: 'usage', label: 'Usage and budgets', icon: 'usage', pages: [
    { id: 'usage-overview', label: 'Usage' },
    { id: 'usage-budgets', label: 'Usage budgets' },
  ] },
  { id: 'advanced', label: 'Advanced settings', icon: 'about', pages: [
    { id: 'status', label: 'Status' },
    { id: 'feedback', label: 'Feedback', advanced: true },
    { id: 'about', label: 'About DS SuperAgent' },
  ] },
]

const pages = SETTINGS_GROUPS.flatMap(group => group.pages)
export const SETTINGS_SECTIONS = pages.flatMap(page => page.tabs ?? [page])

const searchTerms = {
  overview: ['settings', 'home', '概览', '设置', '首页'],
  general: ['default folder', 'working directory', 'default directory', 'default work directory', '默认工作文件夹', '默认文件夹', '默认目录', '默认工作目录', '預設資料夾'],
  appearance: ['look and feel', 'theme', 'accent', 'dark mode', 'font size', 'motion', '主题', '配色', '深色模式', '字体', '动画'],
  providers: ['API key', 'model provider', 'endpoint', 'reverse proxy', 'protocol', '密钥', '模型供应商', '反代', '协议'],
  'auxiliary-models': ['classifier', 'classification', 'summary', 'auxiliary model', '辅助模型', '分类模型', '摘要模型'],
  roles: ['agents', 'role model', 'role models', 'instructions', 'prompt', 'thinking effort', 'provider default', '智能体', '角色模型', '角色指令', '提示词', '推理强度', ...ROLE_IDS.map(roleName)],
  presets: ['role preset', '角色预设', '智能体预设'],
  capabilities: ['skill', 'MCP', 'tool permissions', 'tool authorization', 'tool approval', 'tool access', 'bundle', 'loading policy', '工具授权', '工具权限', '工具审批', '技能', '能力包', '加载策略'],
  'built-in-plugins': ['agent plugins', '插件'],
  workspaces: ['projects', 'linked folders', 'repository', 'source links', '工作空间', '项目', '仓库', '关联目录', '关联来源'],
  execution: ['remote host', 'device', 'pairing', 'execution target', '远程环境', '远端', '执行目标', '设备配对'],
  'remote-clients': ['client access', '客户端授权'],
  connectors: ['OAuth', 'authorization', 'mailbox', 'GitHub', 'Feishu', '飞书', '授权', '邮箱'],
  im: ['messaging', 'chat', '即时消息', '即时通讯'],
  'scheduled-tasks': ['schedule', 'automation', '定时', '自动化'],
  'execution-pauses': ['pause', 'resume', 'background', '暂停', '恢复执行', '后台'],
  'source-classification': ['filter', 'event rules', '事件过滤', '来源分类', '消息过滤'],
  preparations: ['proactive rules', 'background', '主动规则', '后台准备'],
  memory: ['recall', 'forget', 'retention', 'context', 'memory retrieval', '召回', '遗忘', '记忆管理', '记忆检索', '上下文'],
  'operation-policy': ['operation permissions', 'access rules', 'approval', '操作授权', '审批', '权限策略', '操作权限'],
  'credential-resources': ['import', 'credentials', '凭据导入', '凭证'],
  'usage-overview': ['tokens', 'costs', 'pricing', '费用', '开销', '用量统计'],
  'usage-budgets': ['quota', 'limits', 'foreground reserve', 'concurrency', '额度', '限额', '预算', '前台预留', '并发'],
  status: ['backup', 'restore', 'diagnostics', 'update', '备份', '恢复', '诊断', '更新'],
  'chat-secrets': ['API key', '凭据'],
}

const normalizeSearch = text => text.normalize('NFKC').toLowerCase().replace(/[\s_-]+/gu, ' ').trim()
const searchLabels = label => [label, t(label), DICTIONARY.zh[label], DICTIONARY['zh-TW'][label]].filter(Boolean)
const availableOrOverview = (entry, available) => entry.id === 'overview' || available(entry)

export function searchSettings(query, available = () => true) {
  const phrase = normalizeSearch(query)
  if (!phrase) return []
  const words = phrase.split(' ')
  const exact = []
  const partial = []
  for (const group of SETTINGS_GROUPS) {
    for (const entry of settingsParts(group, available)) {
      const path = [...new Set([group.label, entry.page.label, entry.label])]
      const labels = [group.label, group.shortLabel, entry.page.label].filter(Boolean).flatMap(searchLabels)
      const terms = [...searchLabels(entry.label), ...(searchTerms[entry.id] ?? [])]
      const text = normalizeSearch([...labels, ...terms].join(' '))
      if (!words.every(word => text.includes(word))) continue
      const hits = terms.some(term => normalizeSearch(term) === phrase) ? exact : partial
      hits.push({ id: entry.id, group: group.id, label: path.map(label => t(label)).join(' › ') })
    }
  }
  return [...exact, ...partial]
}

export function settingsTarget(id, available = () => true) {
  for (const group of SETTINGS_GROUPS) {
    const page = group.pages.find(item => item.id === id || item.tabs?.some(tab => tab.id === id))
    if (page) {
      const entries = page.tabs ?? [page]
      const section = entries.find(entry => (page.id === id || entry.id === id) && availableOrOverview(entry, available))
      return section ? { group, page, section } : null
    }
    if (group.id === id) {
      const first = settingsParts(group, available)[0]
      if (!first) return null
      const { page: parent, ...section } = first
      return { group, page: parent, section }
    }
  }
  return null
}

export function settingsParts(group, available = () => true) {
  if (!group) return []
  return group.pages.flatMap(page => {
    const entries = page.tabs ?? [page]
    return entries.filter(entry => availableOrOverview(entry, available)).map(entry => ({
      ...entry, page,
    }))
  })
}
