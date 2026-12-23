import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

const theme = { preference: 'system', fontSizes: { text: 14 } }
const remotes = { theme: { getTheme: () => theme, overrideTokens: () => () => {} } }
const previous = 'Draft {{goal}} under {{constraints}}.'
const current = 'Check {{goal}} under {{constraints}}.'

async function openEditor(context) {
  let state
  const product = await mountProduct(context, { remotes,
    settings(initial) {
      if (state) return state
      const roles = {
        main: { ...initial.roles.main, instructions: 'Be concise.' },
        router: { ...initial.roles.router, name: 'Router', instructions: 'Plan {{goal}}.' },
        worker: { ...initial.roles.worker, name: 'Worker', instructions: current, skills: ['office'] },
      }
      state = { ...initial, roles, revision: 3, providers: initial.providers.map(provider => ({ ...provider, key: { configured: true } })), history: [
        { revision: 3, updatedAt: 300, roles },
        { revision: 2, updatedAt: 200, roles: { ...roles, worker: { ...roles.worker, instructions: previous,
          model: { provider: 'older', model: 'previous' }, skills: [] } } },
      ] }
      return state
    },
    responses: {
      'settings-save': ({ roles, expectedRevision }) => {
        if (expectedRevision !== state.revision) {
          throw Object.assign(new Error('Version changed.'), { code: 'CONFIG_REVISION_CONFLICT' })
        }
        const entry = { roles: structuredClone(roles), revision: state.revision + 1, updatedAt: 400 }
        state = { ...state, ...entry, history: [entry, ...state.history] }
        return { ...entry, uses: [] }
      },
    },
  })
  const { click, document, findButton, requests } = product
  await click(findButton('Settings'))
  const dialog = document.querySelector('.bt-superagent-settings')
  await click([...dialog.querySelectorAll('.bt-settings-item')].find(item =>
    item.querySelector('.bt-settings-label')?.textContent === 'Roles'))
  await click(findButton('Roles', dialog.querySelector('.bt-settings-anchors')))
  const field = role => dialog.querySelector(`textarea[aria-label="${role} instructions"]`)
  for (const role of ['Main', 'Router', 'Worker']) {
    const section = field(role).closest('details')
    assert.equal(section.open, false)
    await click(section.querySelector('summary'))
    assert.ok(section.open)
    assert.ok(!section.querySelector('details'))
  }
  const editor = role => field(role).closest('.bt-role-instructions')
  const action = (role, title) => findButton(title, editor(role))
  const save = () => click(findButton('Save configuration', dialog))
  const saves = () => requests.filter(item => item.endpoint === 'settings-save').map(item => item.payload)
  return { ...product, dialog, field, editor, action, save, saves }
}

test('variable buttons preserve the insertion position, focus and UTF-8 budget for each role', async context => {
  const { click, fill, field, editor, document, save, saves, responses, act } = await openEditor(context)
  const buttons = role => [...editor(role).querySelectorAll('button[aria-label^="Insert "]')]
  for (const [role, required] of [['Main', 0], ['Router', 1], ['Worker', 2]]) {
    assert.deepEqual(buttons(role).map(item => item.getAttribute('aria-label')),
      ['{{goal}}', '{{constraints}}', '{{evidence}}'].map((name, i) => 'Insert ' + name + (i < required ? ' (required)' : '')))
  }
  const input = field('Main')
  const [goal, constraints, evidence] = buttons('Main')
  await click(goal)
  assert.equal(input.value, 'Be concise.{{goal}}')
  assert.equal(document.activeElement, input)
  assert.equal(input.selectionStart, input.value.length)
  input.setSelectionRange(0, 0)
  await click(evidence)
  await click(constraints)
  assert.equal(input.value, '{{evidence}}{{constraints}}Be concise.{{goal}}')
  assert.equal(input.selectionStart, '{{evidence}}{{constraints}}'.length)
  await fill(input, '检查旧目标。')
  input.setSelectionRange(2, 5)
  await click(goal)
  assert.equal(input.value, '检查{{goal}}。')
  assert.equal(input.selectionStart, 10)
  assert.equal(input.selectionEnd, 10)
  assert.ok(editor('Main').textContent.includes('17 / 16384 bytes'))
  await fill(input, '{{go')
  await click(input.closest('details').querySelector('summary'))
  await save()
  assert.equal(document.activeElement, input)
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  assert.equal(saves().length, 0)
  await fill(input, '中'.repeat(5458) + 'ab')
  await click(goal)
  assert.ok(editor('Main').textContent.includes('16384 / 16384 bytes'))
  assert.equal(input.getAttribute('aria-invalid'), 'false')
  await click(goal)
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  await save()
  assert.equal(saves().length, 0)
  await fill(input, '')
  const gate = Promise.withResolvers()
  const write = responses['settings-save']
  responses['settings-save'] = async payload => { await gate.promise; return write(payload) }
  await save()
  assert.ok(input.disabled && buttons('Main').every(item => item.disabled))
  await act(async () => gate.resolve())
  assert.equal(saves()[0].roles.main.instructions, '')
  assert.ok(!input.disabled && buttons('Main').every(item => !item.disabled))
})

test('role previews distinguish example input from fixed hints and never send a turn or persist the example', async context => {
  const { click, fill, field, editor, action, requests, save, saves } = await openEditor(context)
  const start = requests.length
  for (const role of ['Main', 'Router', 'Worker']) {
    const text = `${role} reviews {{goal}} under {{constraints}} using {{evidence}}.`
    await fill(field(role), text)
    const preview = action(role, 'Preview')
    await click(preview)
    const section = editor(role)
    assert.equal(preview.getAttribute('aria-expanded'), 'true')
    assert.match(section.textContent, /Example turn input/u)
    assert.match(section.textContent, /current turn input/u)
    assert.match(section.textContent, /Fixed hints/u)
    assert.match(section.textContent, /next turn\. Running turns keep their version/u)
    const example = section.querySelector('input')
    assert.equal(example.value, 'Summarize the changes in the draft.')
    await fill(example, '<draft> $& {{goal}}')
    assert.equal(section.querySelector('pre').textContent,
      `${role} reviews <draft> $& {{goal}} under current Ticket constraints using the supplied evidence cards.`)
    assert.equal(section.querySelector('draft'), null)
    assert.equal(field(role).value, text)
    await click(preview)
    assert.equal(preview.getAttribute('aria-expanded'), 'false')
  }
  assert.deepEqual(requests.slice(start).filter(item => ['send', 'work-follow-up', 'settings-save', 'preset-apply'].includes(item.endpoint)), [])
  await save()
  assert.equal(saves().length, 1)
  assert.doesNotMatch(JSON.stringify(saves()[0]), /<draft>|Summarize the changes/u)
})

test('the editor prevents invalid saves, reports missing placeholders and counts UTF-8 bytes', async context => {
  const { click, fill, field, editor, action, save, saves } = await openEditor(context)
  await fill(field('Main'), '界'.repeat(5462))
  assert.match(editor('Main').textContent, /16386 \/ 16384 bytes/u)
  assert.match(editor('Main').querySelector('[role=alert]').textContent, /UTF-8/u)
  await save()
  await fill(field('Main'), 'Explain in plain language.')
  assert.equal(field('Main').getAttribute('aria-invalid'), 'false')
  await fill(field('Router'), 'Plan it.')
  assert.match(editor('Router').querySelector('[role=alert]').textContent, /\{\{goal\}\}/u)
  await save()
  await fill(field('Router'), '')
  await fill(field('Worker'), '{{goal}} only')
  assert.equal(field('Worker').getAttribute('aria-invalid'), 'true')
  assert.match(editor('Worker').querySelector('[role=alert]').textContent, /\{\{constraints\}\}/u)
  await fill(field('Worker'), '{{goal}} {{constraints}} {{unknown}}')
  await click(action('Worker', 'Preview'))
  assert.equal(editor('Worker').querySelector('pre'), null)
  await save()
  assert.equal(saves().length, 0)
  await click(action('Worker', 'Restore default'))
  assert.equal(editor('Worker').querySelector('pre').textContent, 'Built-in instructions only')
  await save()
  assert.equal(saves().length, 1)
  assert.equal(saves()[0].roles.router.instructions, '')
  assert.equal(saves()[0].roles.worker.instructions, '')
})

test('version comparison restores only the selected instructions into the draft and keeps the normal revision check', async context => {
  const { click, document, fill, field, editor, action, save, saves } = await openEditor(context)
  await fill(field('Main'), 'An unrelated draft edit.')
  await click(action('Worker', 'Compare versions'))
  const section = editor('Worker')
  const version = section.querySelector('button[aria-label^="Worker instruction version:"]')
  assert.equal(version.dataset.value, '2')
  assert.deepEqual([...section.querySelectorAll('pre')].map(entry => entry.textContent), [previous, current])
  assert.equal(section.querySelector('del').textContent, 'Draft')
  assert.equal(section.querySelector('ins').textContent, 'Check')
  await chooseMenu(version, 3, click)
  assert.ok(document.activeElement === version)
  assert.equal(field('Worker').value, current)
  assert.equal(action('Worker', 'Restore version').disabled, true)
  await chooseMenu(version, 2, click)
  await click(action('Worker', 'Restore version'))
  assert.equal(document.activeElement, field('Worker'))
  assert.equal(field('Worker').value, previous)
  assert.equal(field('Main').value, 'An unrelated draft edit.')
  assert.equal(saves().length, 0)
  await save()
  const [submitted] = saves()
  assert.equal(submitted.expectedRevision, 3)
  assert.equal(submitted.roles.main.instructions, 'An unrelated draft edit.')
  assert.equal(submitted.roles.worker.instructions, previous)
  assert.equal(submitted.roles.worker.model.provider, 'deepseek-official')
  assert.equal(submitted.roles.worker.model.model, 'chat')
  assert.deepEqual([...submitted.roles.worker.skills], ['office'])
  const menu = await openMenu(editor('Worker').querySelector('button[aria-label^="Worker instruction version:"]'), click)
  assert.equal(menu.querySelector('[role=menuitemradio]').dataset.value, '4')
  await click(action('Worker', 'Restore default'))
  assert.equal(field('Worker').value, '')
  assert.equal(saves().length, 1)
  await save()
  assert.equal(saves()[1].expectedRevision, 4)
  assert.equal(saves()[1].roles.worker.instructions, '')
})

test('a conflicting restore keeps the draft for review and saves against the newer revision only after rebase', async context => {
  const { action, click, dialog, field, findButton, responses, save, saves } = await openEditor(context)
  await click(action('Worker', 'Compare versions'))
  await click(action('Worker', 'Restore version'))
  const other = structuredClone(responses.settings().roles)
  other.main.instructions = 'New instructions from another window.'
  responses['settings-save']({ roles: other, expectedRevision: 3 })
  await save()
  assert.equal(field('Worker').value, previous)
  assert.equal(saves()[0].expectedRevision, 3)
  await click(findButton('Merge my edits', dialog))
  assert.ok(dialog.ownerDocument.activeElement === dialog.querySelector('button[aria-label^="Main model:"]'))
  assert.equal(saves().length, 1)
  assert.equal(field('Main').value, other.main.instructions)
  assert.equal(field('Worker').value, previous)
  await save()
  assert.equal(saves()[1].expectedRevision, 4)
  assert.equal(saves()[1].roles.worker.instructions, previous)
  assert.equal(saves()[1].roles.main.instructions, other.main.instructions)
  assert.equal(responses.settings().revision, 5)
})
