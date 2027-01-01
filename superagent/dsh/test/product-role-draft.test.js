import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

const theme = { preference: 'system', fontSizes: { text: 14 } }
const remotes = { theme: { getTheme: () => theme, overrideTokens: () => () => {} } }

test('role cards preserve a source-only edit when another window changes Main and preview the merged choices', async context => {
  let saved
  const { click, document, findButton, key, requests } = await mountProduct(context, { remotes,
    settings(initial) {
      if (saved) return saved
      const provider = initial.providers[0]
      const follower = { ...initial.roles.router, modelSource: 'main' }
      saved = { ...initial, roles: { main: initial.roles.main, router: follower, worker: { ...follower } },
        providers: [{ ...provider, key: { configured: true } }, { id: 'other', name: 'Other', models: [{ model: 'long/name', name: 'Long '.repeat(40) }] }] }
      return saved
    }, responses: {
      'settings-efforts': ({ provider }) => ({ efforts: provider === 'other' ? [{ id: 'high' }] : [] }),
      'settings-save': ({ expectedRevision, roles }) => {
        if (expectedRevision !== saved.revision) throw Object.assign(new Error('Conflict'), { code: 'CONFIG_REVISION_CONFLICT' })
        saved = { ...saved, roles, revision: saved.revision + 1 }
        return saved
      },
    },
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const page = document.querySelector('[data-part=roles]')
  const picker = label => page.querySelector(`button[aria-label^="${label} model:"]`)
  assert.deepEqual([...page.querySelectorAll('h3')].map(title => title.textContent), ['Main', 'Router', 'Worker'])
  assert.equal(page.querySelector('table, [role=alert]'), null)
  assert.equal(page.querySelector('[aria-label="Worker instructions"]').closest('details').open, false)
  const menu = await openMenu(picker('Router'))
  const first = menu.querySelector('[role=menuitemradio]')
  assert.equal(first.getAttribute('aria-label'), 'Follow Main')
  await key(first, 'ArrowDown')
  await key(document.activeElement, 'Enter')
  assert.equal(document.activeElement, picker('Router'))
  assert.match(page.textContent, /Unsaved role changes/u)
  const route = { provider: 'other', model: 'long/name' }
  saved = { ...saved, revision: 2, roles: Object.fromEntries(Object.entries(saved.roles).map(([id, profile]) => [id, { ...profile, model: route }])) }
  await click(findButton('Save configuration', page))
  assert.match(page.textContent, /Latest configuration v2/u)
  assert.match(page.querySelector('.bt-settings-latest').textContent, /other\/long\/name/u)
  assert.equal(picker('Main').dataset.value, 'deepseek-official/chat')
  await click(findButton('Merge my edits', page))
  assert.equal(picker('Router').dataset.value, 'deepseek-official/chat')
  assert.equal(picker('Main').dataset.value, 'other/long/name')
  assert.ok(picker('Worker').title.includes('other/long/name'))
  assert.ok(page.querySelector('button[aria-label^="Worker thinking effort:"]'))
  assert.equal(page.querySelector('button[aria-label^="Router thinking effort:"]'), null)
  await click(findButton('Save configuration', page))
  assert.equal(saved.roles.router.modelSource, 'custom')
  assert.equal(saved.roles.worker.modelSource, 'main')
  assert.equal(saved.roles.worker.model.model, 'long/name')
  await chooseMenu(picker('Main'), 'deepseek-official/chat', click)
  assert.ok(picker('Worker').title.includes('deepseek-official/chat'))
  await chooseMenu(picker('Router'), 'main', click)
  await click(findButton('Save configuration', page))
  assert.equal(saved.roles.router.modelSource, 'main')
  assert.equal(requests.filter(item => item.endpoint === 'settings-save').length, 3)
  await chooseMenu(picker('Router'), 'deepseek-official/chat', click)
  await click(findButton('Cancel', page))
  await click(findButton('Discard changes'))
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  assert.equal(document.querySelector('[aria-label^="Router model:"]').dataset.value, 'main')
  assert.equal(requests.filter(item => item.endpoint === 'settings-save').length, 3)
})

test('merging an effort edit keeps the independent model selected in another window', async context => {
  let saved
  const { click, document, findButton } = await mountProduct(context, { remotes,
    settings(initial) {
      saved ??= { ...initial, roles: { ...initial.roles, worker: { ...initial.roles.worker, modelSource: 'main' } },
        providers: [{ ...initial.providers[0], key: { configured: true }, models: [{ model: 'chat' }, { model: 'next' }] }] }
      return saved
    }, responses: {
      'settings-efforts': () => ({ efforts: [{ id: 'high' }] }),
      'settings-save': ({ expectedRevision, roles }) => {
        if (expectedRevision !== saved.revision) throw Object.assign(new Error('Conflict'), { code: 'CONFIG_REVISION_CONFLICT' })
        saved = { ...saved, roles, revision: saved.revision + 1 }
        return saved
      },
    },
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const page = document.querySelector('[data-part=roles]')
  await chooseMenu(page.querySelector('[aria-label^="Worker thinking effort:"]'), 'high', click)
  const worker = { ...saved.roles.worker, modelSource: 'custom', model: { provider: 'deepseek-official', model: 'next' } }
  saved = { ...saved, revision: 2, roles: { ...saved.roles, worker } }
  await click(findButton('Save configuration', page))
  await click(findButton('Merge my edits', page))
  await click(findButton('Save configuration', page))
  assert.equal(saved.roles.worker.modelSource, 'custom')
  assert.deepEqual(saved.roles.worker.model, { ...worker.model, effort: 'high' })
})

test('effort names and descriptions follow the current language independently while the draft keeps raw IDs', async context => {
  const dictionaries = new Map()
  let active = 'en'
  const locale = {
    register(_namespace, id, dictionary) { dictionaries.set(id, dictionary) },
    getLocale: () => ({ active, locales: [] }),
    bind: () => (key, params) => (dictionaries.get(active)?.[key] ?? key).replace('{role}', params?.role ?? ''),
  }
  const efforts = [
    { id: 'off', name: 'Off', description: 'Use for simple tasks that do not need reasoning.' },
    { id: 'low', name: 'Low', description: 'Prefer for routine or latency-sensitive tasks.' },
    { id: 'vendor-high', name: 'High', description: 'The default balance for most tasks.' },
    { id: 'max', name: 'Max', description: 'Reserve for the hardest quality-first tasks.' },
    { id: 'custom', name: 'Save', description: 'Prefer for routine or latency-sensitive tasks.' },
    { id: 'special', name: 'High', description: 'Cancel' },
    { id: 'bare', name: 'Turbo' },
  ]
  const { click, document, findButton, setWide, fill } = await mountProduct(context, {
    remotes: { ...remotes, locale }, responses: { 'settings-efforts': () => ({ efforts }) },
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const field = document.querySelector('textarea[aria-label="Worker instructions"]')
  await fill(field, 'Check {{goal}} {{constraints}}')
  const trigger = document.querySelector('[aria-label^="Main thinking effort:"]')
  await chooseMenu(trigger, 'vendor-high', click)
  const menu = await openMenu(trigger)
  for (const [id, labels] of Object.entries({
    zh: ['服务商默认', '关闭', '低', '高', '最高'], 'zh-TW': ['供應商預設', '關閉', '低', '高', '最高'],
    de: ['Anbieterstandard', 'Aus', 'Niedrig', 'Hoch', 'Maximal'], es: ['Predeterminado del proveedor', 'Desactivado', 'Bajo', 'Alto', 'Máximo'],
    fr: ['Par défaut du fournisseur', 'Désactivé', 'Faible', 'Élevé', 'Maximal'], ja: ['プロバイダーの既定値', 'オフ', '低', '高', '最高'],
    ko: ['제공업체 기본값', '끔', '낮음', '높음', '최고'], en: ['Provider default', 'Off', 'Low', 'High', 'Max'],
  })) {
    active = id
    await setWide(true)
    const items = [...menu.querySelectorAll('[role=menuitemradio]')]
    assert.deepEqual(items.map(item => item.getAttribute('aria-label')), [...labels, 'Save', labels[3], 'Turbo'], id)
    assert.equal(trigger.dataset.value, 'vendor-high')
    assert.ok(trigger.getAttribute('aria-label').endsWith(labels[3]))
    assert.equal(field.value, 'Check {{goal}} {{constraints}}')
    const descriptions = items.map(item => item.getAttribute('aria-description'))
    assert.equal(descriptions[0], null)
    assert.equal(descriptions[5], descriptions[2])
    assert.equal(descriptions[6], 'Cancel')
    assert.equal(descriptions[7], null)
    for (const [index, level] of efforts.slice(0, 4).entries()) {
      const description = descriptions[index + 1]
      assert.ok(description && (description === level.description) === (id === 'en'), id)
      assert.ok(items[index + 1].textContent.includes(description))
    }
  }
})

test('a catalog refresh replaces effort choices for the same route and keeps the draft', async context => {
  let level = 'high'
  const { click, document, emit, fill, findButton } = await mountProduct(context, { remotes,
    responses: { 'settings-efforts': () => ({ efforts: [{ id: level }] }) },
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const notes = document.querySelector('[aria-label="Worker instructions"]')
  await fill(notes, 'Edited {{goal}} {{constraints}}')
  level = 'low'
  await emit('account-ui/change', {}, true)
  const menu = await openMenu(document.querySelector('[aria-label^="Worker thinking effort:"]'))
  assert.deepEqual([...menu.querySelectorAll('[role=menuitemradio]')].map(item => item.dataset.value), ['', 'low'])
  assert.equal(notes.value, 'Edited {{goal}} {{constraints}}')
})

test('selecting provider default clears an unsupported effort even when switching back before saving', async context => {
  let saved
  const { click, document, findButton } = await mountProduct(context, { remotes,
    settings(initial) {
      saved ??= { ...initial, roles: { ...initial.roles, worker: { ...initial.roles.worker, modelSource: 'main',
        model: { ...initial.roles.main.model, effort: 'high' } } },
        providers: [{ ...initial.providers[0], key: { configured: true }, models: [{ model: 'chat' }, { model: 'next' }] }] }
      return saved
    }, responses: {
      'settings-efforts': ({ model }) => ({ efforts: [{ id: model === 'chat' ? 'high' : 'low' }] }),
      'settings-save': ({ roles }) => { saved = { ...saved, revision: 2, roles }; return saved },
    },
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const page = document.querySelector('[data-part=roles]')
  const main = page.querySelector('[aria-label^="Main model:"]')
  await chooseMenu(main, 'deepseek-official/next', click)
  const effort = page.querySelector('[aria-label^="Worker thinking effort:"]')
  const levels = await openMenu(effort)
  assert.deepEqual([...levels.querySelectorAll('[role=menuitemradio]')].map(item => item.dataset.value), ['', 'low'])
  await chooseMenu(effort, '', click)
  await chooseMenu(main, 'deepseek-official/chat', click)
  await click(findButton('Save configuration', page))
  assert.equal(saved.roles.worker.model.effort, undefined)
})

test('a rejected independent Worker route focuses its own menu and can be repaired without losing instructions', async context => {
  let saved
  const { click, document, fill, findButton } = await mountProduct(context, { remotes,
    settings(initial) {
      saved ??= { ...initial, roles: { ...initial.roles,
        worker: { ...initial.roles.worker, name: 'Reviewer', modelSource: 'custom', model: { provider: 'missing', model: 'gone' } } } }
      return saved
    }, responses: {
      'settings-save': ({ roles }) => {
        if (roles.worker.modelSource === 'custom') {
          throw Object.assign(new Error('Worker needs a model served by a configured provider.'), { code: 'INVALID_CONFIG' })
        }
        saved = { ...saved, revision: saved.revision + 1, roles }
        return saved
      },
    },
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const page = document.querySelector('[data-part=roles]')
  const instructions = page.querySelector('[aria-label="Worker instructions"]')
  const section = instructions.closest('details')
  await click(section.querySelector('summary'))
  await fill(instructions, 'Missing placeholders')
  await click(section.querySelector('summary'))
  await click(findButton('Save configuration', page))
  assert.ok(section.open)
  assert.ok(document.activeElement === instructions)
  const draft = 'Verify {{goal}} under {{constraints}}.'
  await fill(instructions, draft)
  await click(findButton('Cancel', page))
  await click(findButton('Save and continue'))
  const worker = page.querySelector('[aria-label^="Worker model:"]')
  assert.equal(worker.getAttribute('aria-invalid'), 'true')
  assert.ok(document.activeElement === worker)
  assert.match(page.querySelector('[role=alert]').textContent, /follow Main/u)
  await chooseMenu(worker, 'main', click)
  await click(findButton('Save configuration', page))
  assert.equal(page.querySelector('[role=alert]'), null)
  assert.equal(saved.roles.worker.instructions, draft)
  assert.equal(saved.roles.worker.modelSource, 'main')
  assert.deepEqual(saved.roles.worker.model, saved.roles.main.model)
})

test('leaving a changed Roles form asks before losing the draft or its destination', async context => {
  const { act, click, document, fill, findButton, key, requests, window } = await mountProduct(context, { remotes })
  const launcher = findButton('Settings')
  await click(launcher)
  const dialog = () => document.querySelector('.bt-superagent-settings')
  const openGroup = async label => {
    const button = [...dialog().querySelectorAll('.bt-settings-item')]
      .find(item => item.querySelector('.bt-settings-label')?.textContent === label)
    await click(button)
  }
  const openRoles = async () => {
    await openGroup('Roles')
    await click(findButton('Roles', dialog().querySelector('.bt-settings-anchors')))
  }
  await openRoles()
  const field = () => dialog().querySelector('[aria-label="Main instructions"]')
  await click(field().closest('details').querySelector('summary'))
  await fill(field(), 'Review the draft before leaving.')
  assert.ok(launcher.closest('[inert]'), 'the workbench cannot receive input behind settings')
  for (const leave of [
    () => click(findButton('Back to workbench', dialog())),
    () => click(document.querySelector('.bt-superagent-settings-layer > .bt-scrim')),
    () => key(field(), 'Escape'),
    () => click(findButton('Cancel', dialog())),
    () => openGroup('Models'),
    () => openGroup('Connect'),
  ]) {
    await leave()
    const confirm = document.querySelector('[role=alertdialog]')
    assert.ok(confirm, 'the leave action is guarded')
    assert.equal(document.activeElement.textContent, 'Keep editing')
    await key(document.activeElement, 'Escape')
    assert.ok(!document.querySelector('[role=alertdialog]'))
    assert.equal(field().value, 'Review the draft before leaving.')
    assert.ok(dialog().contains(document.activeElement))
  }
  await click(findButton('Search', dialog().querySelector('.bt-settings-rail')))
  const search = dialog().querySelector('.bt-set-palette .bt-set-search-input')
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(search, 'backup')
    search.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const result = [...dialog().querySelectorAll('.bt-set-search-hit')]
    .find(item => /Status|状态/u.test(item.textContent))
  await click(result)
  await click(findButton('Keep editing'))
  assert.ok(document.activeElement === result)
  assert.equal(search.value, 'backup')
  await click(result)
  await click(findButton('Discard changes'))
  assert.equal(dialog().querySelector('.bt-anchor[aria-current=location]').textContent, 'Status')
  await openRoles()
  assert.equal(field().value, '')
  await click(field().closest('details').querySelector('summary'))
  await fill(field(), 'Draft before a sidebar jump.')
  await openGroup('Models')
  await click(findButton('Discard changes'))
  assert.equal(document.activeElement.textContent, 'Models')
  await openRoles()
  assert.equal(field().value, '')
  await click(field().closest('details').querySelector('summary'))
  await key(field(), 'Escape')
  await act(async () => delay(30))
  assert.equal(dialog(), null)
  assert.ok(document.activeElement === launcher)
  assert.equal(requests.filter(({ endpoint }) => endpoint === 'settings-save').length, 0)
})
test('same-named models keep a distinct provider label and followers preview the active model', async context => {
  const providerName = 'Long provider '.repeat(10).trim()
  const { click, document, findButton } = await mountProduct(context, { remotes,
    settings(initial) {
      const follower = { ...initial.roles.router, modelSource: 'main' }
      const models = [{ name: 'Chat', model: 'chat' }]
      return { ...initial, roles: { main: initial.roles.main, router: follower, worker: follower },
        providers: [{ id: 'deepseek-official', name: 'First', models }, { id: 'second', name: providerName, models }] }
    },
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const picker = role => document.querySelector('button[aria-label^="' + role + ' model:"]')
  const route = role => document.getElementById(picker(role).getAttribute('aria-describedby'))
  const chip = role => route(role).querySelector('[data-tone=neutral]')
  assert.equal(chip('Main').textContent, 'First')
  assert.equal(chip('Worker'), null)
  assert.equal(route('Worker').textContent, 'Chat · First')
  await chooseMenu(picker('Router'), 'deepseek-official/chat', click)
  await chooseMenu(picker('Main'), 'second/chat', click)
  assert.equal(chip('Main').textContent, providerName)
  assert.equal(chip('Router').textContent, 'First')
  assert.equal(route('Worker').textContent, 'Chat · ' + providerName)
  await chooseMenu(picker('Router'), 'main', click)
  assert.equal(chip('Router'), null)
  assert.equal(route('Router').textContent, route('Worker').textContent)
})
