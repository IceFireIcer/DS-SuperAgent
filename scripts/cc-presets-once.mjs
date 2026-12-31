import { setTimeout as sleep } from 'node:timers/promises'
import { openChoiceMenu, openSettingsPart } from '../app/scripts/packed-settings.mjs'

export async function verifyPresets({ page, call, check, mark, presentation, readOnly, instanceId }) {
  const root = page.locator('[data-run-presets]')
  const revision = async () => (await call('settings')).revision
  const budget = async () => (await call('usage-budget-list')).budgets.find(row => row.level === 'purpose'
    && row.targetId === 'execution' && row.period === 'day')
  const until = async (label, read) => {
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      const value = await read()
      if (value) return value
      await sleep(50)
    }
    throw new Error('Run preset timeout ' + label)
  }
  const choose = async (role, value) => {
    const field = root.locator('[data-run-preset-model="' + role + '"]')
    const menu = await openChoiceMenu(field)
    await menu.locator('[role=menuitemradio][data-value="' + value + '"]').press('Enter')
    await menu.waitFor({ state: 'hidden' })
    check(await field.getAttribute('data-value') === value, 'run preset selected ' + role)
  }
  const mode = async value => {
    await root.locator('[data-run-preset-mode="' + value + '"]').press('Enter')
    await root.locator('[data-run-preset-preview]').waitFor()
    await until('preview focus', () => root.locator('[data-run-preset-preview]').evaluate(node => document.activeElement === node))
  }
  const cancel = async value => {
    await root.locator('[data-run-preset-cancel]').press('Enter')
    await root.locator('[data-run-preset-draft]').waitFor({ state: 'hidden' })
    check(await root.locator('[data-run-preset-mode="' + value + '"]').evaluate(node => document.activeElement === node), 'cancel returns focus')
  }
  const preview = async () => {
    await root.locator('[data-run-preset-preview-button]').press('Enter')
    await root.locator('[data-run-preset-preview]').waitFor()
    await until('review focus', () => root.locator('[data-run-preset-preview]').evaluate(node => document.activeElement === node))
  }
  const request = await call('capability-request', { commandId: 'cc-review-candidate', environment: 'current-profile',
    permissions: ['read'], requiresRestart: true, purpose: 'Review the public provider', candidate: { kind: 'agent-plugin', source: 'npm',
      name: '@deepseek-ai/dsh-subagent-codex', version: '0.3.0-rc.1', dependencies: [] } })
  const card = page.locator('.bt-extension-request').filter({ hasText: request.candidate.name })
  const summary = card.locator('summary')
  const showRequest = async labels => {
    await openSettingsPart(code => page.evaluate(code), 'capabilities', '[data-extension-requests]')
    await summary.press('Enter')
    await until('expanded extension request', () => card.evaluate(node => node.open))
    // The details transition reveals the definitions after the keyboard toggle.
    await card.locator('dt').last().waitFor({ state: 'visible' })
    const fields = await card.locator('dt').allInnerTexts()
    for (const label of labels) {
      check(fields.includes(label), 'missing permission stage ' + label + ' in ' + fields.slice(-4).join(', '))
    }
  }
  await showRequest(['安装', '启用', '资源授权', '操作许可'])
  const approve = card.locator('[data-extension-action=review]').last()
  await approve.press('Enter')
  await card.locator('[data-extension-action=install]').waitFor()
  check(await summary.evaluate(element => document.activeElement === element), 'review returns keyboard focus')
  const reviewed = (await call('capability-request-list')).requests.find(row => row.id === request.id)
  check(reviewed.decision === 'approved' && reviewed.stages.enablement === 'pending'
    && reviewed.stages.resourceGrant === 'pending' && reviewed.stages.actionGrant === 'pending', 'review grants nothing implicitly')
  check(await readOnly.call('capability-request-list', { instanceId }).then(() => false, () => true), 'restricted review')
  await page.locator('.bt-settings-close').press('Enter')
  await page.locator('.bt-superagent-settings').waitFor({ state: 'hidden' })
  mark('extension review focus, scope and grant separation')
  await openSettingsPart(code => page.evaluate(code), 'presets', '[data-run-presets]')
  check(await root.getAttribute('aria-label') === '运行预设', 'Chinese run preset heading')
  const before = await revision()
  const beforeBudget = await budget()
  await mode('low-cost')
  check((await root.innerText()).includes('预计输入 token 数'), 'Chinese editable estimate')
  check((await root.innerText()).includes('需要另行授权'), 'Chinese separate authorization')
  check(await root.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'preset preview fits minimum CSS width')
  await cancel('low-cost')
  check(await revision() === before, 'cancel keeps role version')
  check((await budget())?.revision === beforeBudget?.revision, 'cancel keeps budget version')
  await page.locator('.bt-settings-close').press('Enter')
  await page.locator('.bt-superagent-settings').waitFor({ state: 'hidden' })
  await presentation('en', 1)
  await showRequest(['Installation', 'Activation', 'Resource grant', 'Action permission'])
  await card.locator('[data-extension-action=install]').waitFor()
  check(!await card.locator('[data-extension-action=review]').count(), 'review receipt survives reopening settings')
  await openSettingsPart(code => page.evaluate(code), 'presets', '[data-run-presets]')
  check(await root.getAttribute('aria-label') === 'Run presets', 'English run preset heading')
  await mode('balanced')
  check((await root.innerText()).includes('Estimated cost per request'), 'role cost estimate')
  await cancel('balanced')
  await mode('high-performance')
  check((await root.innerText()).includes('Host Worker slots'), 'actual Host capacity')
  await cancel('high-performance')
  await mode('autonomous')
  check((await root.innerText()).includes('Only enabled rules may run.'), 'autonomy respects enabled rules')
  check((await root.innerText()).includes('Approve a high-risk action'), 'autonomy keeps high-risk approval')
  check((await root.innerText()).includes('Work-specific model locks still apply.'), 'model lock policy preserved')
  const active = await call('settings')
  const worker = active.roles.worker.model.provider + '/' + active.roles.worker.model.model
  await choose('router', 'main')
  await choose('worker', worker)
  await root.locator('[data-run-preset-field=calls]').fill('1000')
  await root.locator('[data-run-preset-field=concurrency]').fill('2')
  await root.locator('[data-run-preset-field=inputTokens]').fill('3072')
  check(await root.locator('[data-run-preset-save]').isDisabled(), 'editing requires another preview')
  await preview()
  check((await root.locator('[data-run-preset-target=router]').innerText()).includes('Follow Main'), 'router follows Main in preview')
  check((await root.locator('[data-run-preset-target=worker]').innerText()).includes('Independent'), 'Worker fixed route in preview')
  const competing = await call('settings-save', { commandId: 'cc-preset-competing-role', expectedRevision: active.revision, roles: active.roles })
  check(competing.revision === active.revision + 1, 'competing settings revision')
  await root.locator('[data-run-preset-save]').press('Enter')
  await until('conflict draft kept', async () => (await root.innerText()).includes('Your draft is still here.'))
  check(await root.locator('[data-run-preset-field=inputTokens]').inputValue() === '3072', 'conflict keeps token estimate')
  check(await root.locator('[data-run-preset-model=router]').getAttribute('data-value') === 'main', 'conflict keeps follow source')
  check(await root.locator('[data-run-preset-save]').isDisabled(), 'conflict blocks old save')
  check(await revision() === competing.revision, 'conflict adds no revision')
  await preview()
  const preparedRevision = Number(await root.locator('[data-run-preset-preview]').getAttribute('data-run-preset-preview'))
  check(preparedRevision === competing.revision, 'fresh preview shows competing version')
  await root.locator('[data-run-preset-save]').press('Enter')
  const applied = root.locator('[data-run-preset-applied]')
  await applied.waitFor()
  const saved = await call('settings')
  check(saved.revision === competing.revision + 1, 'one role revision saved')
  check(saved.roles.router.modelSource === 'main' && saved.roles.worker.modelSource === 'custom', 'saved independent and follow sources')
  const savedBudget = await budget()
  check(savedBudget?.revision === (beforeBudget?.revision ?? 0) + 1, 'one execution budget revision saved')
  check(savedBudget.limits.calls > 0 && savedBudget.limits.calls <= 1000 && savedBudget.limits.concurrency <= 2, 'saved effective budget')
  await until('visible role and budget receipts', async () => {
    const receipt = await applied.innerText()
    return receipt.includes('Configuration v' + saved.revision + ' is active for new turns.')
      && receipt.includes('Execution budget v' + savedBudget.revision + ' · ')
      && receipt.includes(worker + ' · Independent') && receipt.includes(' · Follow Main')
  })
  for (const endpoint of ['preset-run-preview', 'preset-run-apply']) {
    const denied = await readOnly.call(endpoint, { instanceId, draft: { mode: 'balanced' }, commandId: 'cc-readonly-preset',
      expectedRevision: saved.revision, expectedBudgetRevision: savedBudget.revision }).then(() => false,
    error => error.message === 'This client is not authorized for that product operation.' || error.code === 'SOURCE_NOT_AUTHORIZED')
    check(denied, 'read-only refuses ' + endpoint)
  }
  check(await revision() === saved.revision, 'read-only has no setting effect')
  mark('run presets previewed in both languages, edited, cancelled and saved once after a real revision conflict')
  await page.locator('.bt-settings-close').press('Enter')
  await page.locator('.bt-superagent-settings').waitFor({ state: 'hidden' })
  await presentation('zh', 1.25)
}
