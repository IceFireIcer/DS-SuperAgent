import { DICTIONARY, t } from './i18n.js'
import { ROLE_IDS, roleName } from './roles.js'

export const SETTINGS_GROUPS = [
  { id: 'account', label: 'General and account', icon: 'general', cluster: 'setup', pages: [
    { id: 'overview', label: 'Overview' },
    { id: 'general', label: 'Default work folder' },
    { id: 'appearance', label: 'Appearance' },
  ] },
  { id: 'models', label: 'Models', icon: 'models', cluster: 'setup', pages: [
    { id: 'providers', label: 'Providers' },
    { id: 'auxiliary-models', label: 'Auxiliary models' },
  ] },
  { id: 'roles', label: 'Roles', icon: 'roles', cluster: 'setup', pages: [
    { id: 'roles', label: 'Roles' },
    { id: 'presets', label: 'Agent presets' },
  ] },
  { id: 'tools', label: 'Skills and tools', icon: 'tools', cluster: 'setup', pages: [
    { id: 'capabilities', label: 'Capability library' },
    { id: 'extensions', label: 'Extensions' },
    { id: 'built-in-plugins', label: 'Built-in plugins' },
    { id: 'browser', label: 'Browser', tabs: [
      { id: 'browser-resources', label: 'Browser resources' },
      { id: 'browser-plugin', label: 'Browser plugin' },
    ] },
    { id: 'computer', label: 'Computer control' },
  ] },
  { id: 'workspaces', label: 'Workspaces and devices', icon: 'workspaces', cluster: 'work', pages: [
    { id: 'workspaces', label: 'Workspaces' },
    { id: 'execution', label: 'Execution policy' },
    { id: 'remote-clients', label: 'Remote clients' },
  ] },
  { id: 'connect', label: 'Connect', icon: 'connect', cluster: 'work', pages: [
    { id: 'connectors', label: 'Connectors' },
    { id: 'im', label: 'IM' },
    { id: 'phone', label: 'Phone' },
  ] },
  { id: 'work', label: 'Automation and supervision', icon: 'work', cluster: 'work', pages: [
    { id: 'schedules', label: 'Scheduled tasks', tabs: [
      { id: 'calendar', label: 'Calendar' },
      { id: 'scheduled-tasks', label: 'Scheduled tasks' },
    ] },
    { id: 'execution-pauses', label: 'Execution pauses' },
    { id: 'source-classification', label: 'Event classification' },
    { id: 'preparations', label: 'Proactive preparation' },
    { id: 'supervision', label: 'Supervision' },
  ] },
  { id: 'memory', label: 'Memory and context', icon: 'memory', cluster: 'work', pages: [
    { id: 'memory', label: 'Memory' },
  ] },
  { id: 'privacy', label: 'Permissions and privacy', icon: 'privacy', cluster: 'system', pages: [
    { id: 'operation-policy', label: 'Operation policies' },
    { id: 'secrets', label: 'Secrets', tabs: [
      { id: 'chat-secrets', label: 'Secrets' },
      { id: 'credential-resources', label: 'Credential resources' },
    ] },
  ] },
  { id: 'usage', label: 'Usage and budgets', icon: 'usage', cluster: 'system', pages: [
    { id: 'usage-overview', label: 'Usage' },
    { id: 'usage-budgets', label: 'Usage budgets' },
  ] },
  { id: 'advanced', label: 'Advanced and about', icon: 'about', cluster: 'system', pages: [
    { id: 'status', label: 'Status' },
    { id: 'feedback', label: 'Feedback' },
    { id: 'about', label: 'About DS SuperAgent' },
  ] },
]

const pages = SETTINGS_GROUPS.flatMap(group => group.pages)
export const SETTINGS_SECTIONS = pages.flatMap(page => page.tabs ?? [page])

const entryLabels = {
  overview: ['Settings', 'Account', 'Classic Agent mode', 'Sign in to DeepSeek'],
  general: ['General'], appearance: ['Look and feel'],
  providers: ['Models and API keys', 'Models and providers', 'Models', 'Open Models settings', 'Configure models', 'Set up a model',
    'Open settings to set up a custom model'],
  roles: ['Open role settings', 'Choose a model'], capabilities: ['Tool permissions'],
  execution: ['Remote environments'], 'remote-clients': ['Connect to Host'],
  connectors: ['Message channels', 'Connections and messaging'], 'scheduled-tasks': ['Automation tasks'],
  status: ['Advanced settings', 'Open product status', 'Reset app and clear data'], feedback: ['Report a problem'],
}

const searchTerms = {
  overview: ['home', 'login', 'sign in', 'Classic Agent', '首页', '登录', '账户', '經典模式', '登入', '帳戶', '首頁'],
  general: ['一般', '預設工作目錄', '工作資料夾', 'default folder', 'working directory', 'default directory', 'default work directory', '默认工作文件夹', '默认文件夹', '默认目录', '默认工作目录', '預設資料夾'],
  appearance: ['language', 'locale', '语言', '語言', '字型', '主題', '動畫', 'look and feel', 'theme', 'accent', 'dark mode', 'font size', 'motion', '主题', '配色', '深色模式', '字体', '动画'],
  providers: ['金鑰', '供應商', '模型供應商', '反向代理', '開啟模型設定', '設定模型', 'API key', 'model provider', 'endpoint', 'reverse proxy', 'protocol', '密钥', '供应商', '服务商', '模型供应商', '反代', '协议',
    'DeepSeek', 'OpenAI', 'Anthropic', 'Gemini', 'ChatGPT Plan', 'SpaceXSI Plan', 'xAI', '套餐', 'XGit', 'ModelGo', 'StepFun', '阶跃星辰',
    'MiniMax', 'Z.ai', '智谱', 'Kimi', 'Qwen', '通义千问', 'Volcengine', '火山引擎', 'BytePlus', 'SiliconFlow', '硅基流动'],
  'auxiliary-models': ['輔助模型', '摘要模型', '分類模型', 'classifier', 'classification', 'summary', 'auxiliary model', '辅助模型', '分类模型', '摘要模型'],
  roles: ['team', '角色設定', '選擇模型', '角色指令', '推理強度', '提示詞', 'agents', 'role model', 'role models', 'instructions', 'prompt', 'thinking effort', 'provider default', '智能体', '角色模型', '角色指令', '提示词', '推理强度', ...ROLE_IDS.map(roleName)],
  presets: ['角色預設', '智能體預設', 'role preset', '角色预设', '智能体预设', 'run preset', '运行预设', '執行預設',
    'low cost', 'balanced', 'high performance', 'autonomous', '低成本', '均衡', '高性能', '自主运行'],
  capabilities: ['工具授權', '工具權限', '工具核准', '技能庫', '能力庫', 'skill', 'MCP', 'tool permissions', 'tool authorization', 'tool approval', 'tool access', 'bundle', 'loading policy', '工具授权', '工具权限', '工具审批', '技能', '能力包', '加载策略'],
  'built-in-plugins': ['agent plugins', '插件', '內建外掛', '內置插件'],
  extensions: ['extension directory', 'extensions catalog', 'all extensions', '扩展目录', '扩展中心', '全部扩展', '擴充功能目錄'],
  'browser-resources': ['browser profiles', 'cookies', 'browser access', '浏览器资源', '瀏覽器資源', '瀏覽器設定檔'],
  'browser-plugin': ['browser extension', '浏览器插件', '浏览器扩展', '瀏覽器外掛', '瀏覽器擴充功能'],
  computer: ['desktop control', 'computer use', '电脑操控', '电脑控制', '電腦操控', '電腦控制'],
  workspaces: ['工作空間', '專案', '儲存庫', 'projects', 'linked folders', 'repository', 'source links', '工作空间', '项目', '仓库', '关联目录', '关联来源'],
  execution: ['remote', '遠端環境', '裝置配對', '執行目標', 'remote host', 'device', 'pairing', 'execution target', '远端', '执行目标', '设备配对'],
  'remote-clients': ['client access', '客户端授权', '遠端用戶端', '用戶端授權', '連線主機'],
  connectors: ['訊息管道', '飛書', '信箱', '授權', 'OAuth', 'authorization', 'mailbox', 'GitHub', 'Feishu', '飞书', '授权', '邮箱',
    'MCP', 'Amap', '高德地图', 'Gmail', 'X', 'Grok CLI', 'Slack', 'Sentry', 'Cloudflare', 'Vercel', 'Netlify', 'Postman',
    'Notion', 'Dropbox', 'Box', 'DeepWiki', 'Context7', 'Microsoft Learn', 'Linear', 'Atlassian', 'Intercom', 'monday.com',
    'Zapier', 'ClickUp', 'Todoist', 'Attio', 'Asana', 'HubSpot', 'Figma', 'Canva', 'Webflow', 'Wix', 'Miro', 'Supabase',
    'Neon', 'Airtable', 'Hugging Face', 'Stripe', 'PayPal', 'Square', 'Exa', 'Claude Desktop', 'Cursor', 'VS Code'],
  im: ['即時訊息', '即時通訊', '即時通信', 'messaging', 'chat', '即时消息', '即时通讯', '即时通信', '群聊', '群組', '私聊',
    'Feishu', '飞书', '飛書', 'Lark', 'WeChat', '微信', 'WeCom', '企业微信', '企業微信', 'DingTalk', '钉钉', '釘釘', 'QQ', 'Telegram', 'Discord', 'Slack'],
  phone: ['call', 'pair phone', '电话', '通话', '電話', '通話'],
  calendar: ['agenda', '日程', '行事曆', '日曆'],
  'scheduled-tasks': ['定時任務', '排程', '自動化', 'schedule', 'automation', '定时', '自动化'],
  'execution-pauses': ['暫停', '恢復執行', 'pause', 'resume', 'background', '暂停', '恢复执行', '后台'],
  'source-classification': ['事件過濾', '來源分類', '事件分類', 'filter', 'event rules', '事件过滤', '来源分类', '消息过滤'],
  supervision: ['monitor', 'oversight', '监督', '監督', '監控'],
  preparations: ['主動準備', '背景準備', 'proactive rules', 'background', '主动规则', '后台准备'],
  memory: ['記憶檢索', '記憶管理', '遺忘', 'recall', 'forget', 'retention', 'context', 'memory retrieval', '召回', '遗忘', '记忆管理', '记忆检索', '上下文'],
  'operation-policy': ['操作授權', '權限策略', '操作政策', 'operation permissions', 'access rules', 'approval', '操作授权', '审批', '权限策略', '操作权限'],
  'credential-resources': ['匯入憑證', '憑據資源', '憑證資源', 'import', 'credentials', '凭据导入', '凭证'],
  'usage-overview': ['費用', '用量統計', 'tokens', 'costs', 'pricing', '费用', '开销', '用量统计'],
  'usage-budgets': ['預算', '額度', '限額', 'quota', 'limits', 'foreground reserve', 'concurrency', '额度', '限额', '预算', '前台预留', '并发'],
  feedback: ['bug report', '反馈', '回饋', '意見反應'],
  about: ['version', 'release', '版本', '关于', '關於'],
  status: ['進階設定', '備份', '還原', '診斷', 'backup', 'restore', 'diagnostics', 'update', '备份', '恢复', '诊断', '更新'],
  'chat-secrets': ['chat credentials', 'API key', '凭据', '对话凭据', '對話憑據', '對話憑證'],
}

const normalizeSearch = text => text.normalize('NFKC').toLowerCase().replace(/[\s_-]+/gu, ' ').trim()
const searchLabels = label => [label, t(label), DICTIONARY.zh[label], DICTIONARY['zh-TW'][label]].filter(Boolean)
const availableOrOverview = (entry, available) => entry.id === 'overview' || available(entry)

function searchControl(phrase) {
  if (['claude', 'claude code', 'claudecode'].includes(phrase)) return { section: 'roles', control: 'engine-claude-code', label: 'Claude Code' }
  if (phrase === 'codex') return { section: 'roles', control: 'engine-codex', label: 'Codex' }
  if (['code mode', 'codemode', 'ptc', '代码模式', '程式碼模式'].includes(phrase)) {
    return { section: 'roles', control: 'code-mode', label: t('Code Mode availability') }
  }
  if (['agent engine', 'agent engine status', '引擎状态', '引擎狀態', 'agent 引擎状态', 'agent 引擎狀態'].includes(phrase)) {
    return { section: 'roles', control: 'agent-engines', label: t('Agent engine status') }
  }
  if (['mail', 'mailbox', 'mailboxes', '邮箱', '信箱', '郵箱'].includes(phrase)) {
    return { section: 'connectors', control: 'mailbox', label: t('Mailbox') }
  }
  if (['motion', 'animation', 'animations', '动效', '动画', '動效', '動畫'].includes(phrase)) {
    return { section: 'appearance', control: 'animation', label: t('Animation') }
  }
  if (['dark', 'dark mode', 'light', 'light mode', 'color mode', 'colour mode', 'follow system',
    '深色', '浅色', '淺色', '深色模式', '浅色模式', '淺色模式', '颜色模式', '顏色模式', '跟随系统', '跟隨系統'].includes(phrase)) {
    return { section: 'appearance', control: 'color-mode', label: t('Color mode') }
  }
  if (['font', 'font size', 'text size', 'content font size', '字号', '字號', '内容字号', '內容字號', '字体', '字體', '字型', '字体大小', '字型大小'].includes(phrase)) {
    return { section: 'appearance', control: 'font-size', label: t('Content font size') }
  }
  const match = /^(main|router|worker)(?: ?(?:models?|模型))?$/u.exec(phrase)
  if (match) return { section: 'roles', control: match[1] + '-model', label: t('{role} model', { role: roleName(match[1]) }) }
  return null
}

export function searchSettings(query, available = () => true) {
  const phrase = normalizeSearch(query)
  if (!phrase) return []
  const focus = searchControl(phrase)
  const words = phrase.split(' ')
  const exact = []
  const aliases = []
  const partial = []
  for (const group of SETTINGS_GROUPS) {
    for (const entry of settingsParts(group, available)) {
      const path = [...new Set([group.label, entry.page.label, entry.label])]
      const label = path.map(label => t(label)).join(' › ')
      if (entry.id === focus?.section) {
        exact.push({ id: entry.id, group: group.id, label: label + ' › ' + focus.label, control: focus.control })
        continue
      }
      const names = [entry.id, ...searchLabels(entry.label)].map(normalizeSearch)
      const terms = [group.id, entry.page.id, ...(entryLabels[entry.id] ?? []).flatMap(searchLabels),
        ...(searchTerms[entry.id] ?? [])].map(normalizeSearch)
      const parents = path.slice(0, -1).flatMap(searchLabels).map(normalizeSearch)
      const text = [...parents, ...names, ...terms].join(' ')
      if (!words.every(word => text.includes(word))) continue
      const hits = names.includes(phrase) ? exact : terms.includes(phrase) ? aliases : partial
      hits.push({ id: entry.id, group: group.id, label })
    }
  }
  return [...exact, ...aliases, ...partial]
}

export function settingsTarget(id, available = () => true) {
  // The old remote category is now the last two pages of Workspaces and devices.
  if (id === 'remote') return settingsTarget('execution', available) ?? settingsTarget('remote-clients', available)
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
