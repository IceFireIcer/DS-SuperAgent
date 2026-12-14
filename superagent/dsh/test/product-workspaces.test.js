import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

const web = { id: 'web', root: '/fixture/repo/web', title: 'web' }
const notes = { id: 'notes', root: '/fixture/notes', title: 'notes' }
const hint = 'Choose an authorized default work directory above to start a new Main conversation.'

async function general(t, options, responses) {
  const product = await mountProduct(t, { responses: { 'directory-options': () => options, ...responses } })
  const { click, document, findButton } = product
  await click(findButton('Settings'))
  const dialog = document.querySelector('[role="dialog"]')
  await click([...dialog.querySelectorAll('.bt-settings-item')]
    .find(button => button.querySelector('.bt-settings-label')?.textContent === 'General'))
  const pane = dialog.querySelector('[data-part="general"]')
  assert.ok(pane.textContent.includes('Instance default directory'))
  return { ...product, pane, button: name => findButton(name, pane) }
}

test('General creates a folderless workspace, keeps the draft on failure and retries the same command', async t => {
  const attempts = []
  const { button, click, document, fill, key, pane, requests } = await general(t, { default: null, directories: [] }, {
    'workspace-list': () => ({ projects: [], workspaces: [] }),
    'workspace-save': input => {
      attempts.push(input)
      if (attempts.length === 1) throw new Error('Try again.')
      return { id: 'research', name: input.name, revision: 1, projectIds: input.projectIds }
    },
  })
  assert.ok(pane.textContent.includes(hint))
  const create = button('New workspace')
  await click(create)
  const name = pane.querySelector('input[aria-label="Workspace name"]')
  assert.equal(document.activeElement, name)
  assert.equal(button('Create workspace').disabled, true)
  await fill(name, 'Research')
  await click(button('Create workspace'))
  assert.match(pane.querySelector('[role="alert"]').textContent, /Try again/u)
  assert.equal(name.value, 'Research')
  await click(button('Create workspace'))
  assert.equal(attempts.length, 2)
  assert.deepEqual(attempts[1], attempts[0])
  assert.ok(attempts[0].commandId)
  assert.deepEqual(attempts[0], { commandId: attempts[0].commandId, instanceId: 'fixture', name: 'Research',
    expectedRevision: 0, projectIds: [] })
  assert.equal(document.activeElement, create)
  const edit = button('Edit workspace Research')
  assert.match(edit.closest('.bt-set-row').textContent, /No folder/u)
  assert.ok(pane.textContent.includes(hint))
  await click(edit)
  await key(document.activeElement, 'Escape')
  assert.equal(document.activeElement, edit)
  assert.equal(requests.some(request => ['directory-register', 'directory-default-save', 'main-conversation-create'].includes(request.endpoint)), false)
})

test('General shows the repository and saves project and workspace links using IDs only', async t => {
  const project = { id: 'project-web', kind: 'repository', root: '/fixture/repo', name: 'Web', environmentIds: [web.id], revision: 2 }
  const workspace = { id: 'workspace-web', name: 'Team', projectIds: [project.id], revision: 4 }
  const { button, click, fill, pane, requests } = await general(t, {
    default: { root: web.root, environmentId: web.id }, directories: [web, notes],
  }, {
    'workspace-list': () => ({ projects: [project], workspaces: [workspace] }),
    'workspace-project-save': input => ({ ...project, name: input.name, environmentIds: input.environmentIds, revision: 3 }),
    'workspace-save': input => ({ ...workspace, name: input.name, projectIds: input.projectIds, revision: 5 }),
  })
  assert.equal(pane.textContent.includes(hint), false)
  const summary = button('Edit project Web').closest('.bt-set-row').textContent
  assert.ok(summary.includes('Repository root: /fixture/repo'))
  assert.ok(summary.includes(web.root))
  await click(button('Edit project Web'))
  await fill(pane.querySelector('[aria-label="Project name"]'), 'Client')
  const checkboxes = pane.querySelectorAll('[aria-label="Linked folders"] input[type="checkbox"]')
  assert.equal(checkboxes.length, 2)
  assert.equal(checkboxes[0].checked, true)
  await click(checkboxes[0])
  await click(checkboxes[1])
  await click(button('Save changes'))
  const projectRequest = requests.find(request => request.endpoint === 'workspace-project-save').payload
  assert.deepEqual(projectRequest, { instanceId: 'fixture', commandId: projectRequest.commandId, projectId: project.id,
    name: 'Client', expectedRevision: 2, environmentIds: [notes.id] })
  assert.ok(button('Edit project Client').closest('.bt-set-row').textContent.includes(notes.root))
  assert.ok(button('Edit workspace Team').closest('.bt-set-row').textContent.includes('Client'))
  await click(button('Edit workspace Team'))
  await fill(pane.querySelector('[aria-label="Workspace name"]'), 'Design')
  await click(pane.querySelector('[aria-label="Linked projects"] input[type="checkbox"]'))
  await click(button('Save changes'))
  const workspaceRequest = requests.find(request => request.endpoint === 'workspace-save').payload
  assert.deepEqual(workspaceRequest, { instanceId: 'fixture', commandId: workspaceRequest.commandId, workspaceId: workspace.id,
    name: 'Design', expectedRevision: 4, projectIds: [] })
  assert.match(button('Edit workspace Design').closest('.bt-set-row').textContent, /No folder/u)
  assert.equal(requests.some(request => ['directory-register', 'directory-default-save'].includes(request.endpoint)), false)
})

test('an unavailable default keeps the Main hint even when a manual project references a registered folder', async t => {
  const { button, click, fill, pane } = await general(t, { directories: [notes],
    default: { environmentId: 'missing', root: null, unavailable: true } }, {
    'workspace-list': () => ({ projects: [], workspaces: [] }),
    'workspace-project-save': input => ({ id: 'manual', revision: 1, kind: 'manual', root: null,
      name: input.name, environmentIds: input.environmentIds }),
  })
  await click(button('New project'))
  await fill(pane.querySelector('[aria-label="Project name"]'), 'Notes')
  await click(pane.querySelector('[aria-label="Linked folders"] input[type="checkbox"]'))
  await click(button('Create project'))
  assert.ok(button('Edit project Notes').closest('.bt-set-row').textContent.includes(notes.root))
  assert.ok(pane.textContent.includes(hint))
})
