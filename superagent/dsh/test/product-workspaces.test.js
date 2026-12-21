import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu } from './helpers/menu-select.js'

const web = { id: 'web', root: '/fixture/repo/web', title: 'web' }
const notes = { id: 'notes', root: '/fixture/notes', title: 'notes' }
const hint = 'Choose an authorized default work folder to start a new conversation.'

async function openWorkspaces(t, options, responses) {
  const product = await mountProduct(t, { responses: { 'directory-options': () => options, ...responses } })
  const { click, document, findButton } = product
  await click(findButton('Settings'))
  const dialog = document.querySelector('.bt-superagent-settings')
  await click(dialog.querySelector('[data-group="workspaces"]'))
  const pane = dialog.querySelector('[data-part="workspaces"]')
  assert.ok(pane.textContent.includes('Default work folder'))
  assert.ok(pane.querySelector('button[aria-label^="Default work folder:"]'))
  return { ...product, pane, button: name => findButton(name, pane) }
}

test('Workspaces creates a folderless workspace, keeps the draft on failure and retries the same command', async t => {
  const attempts = []
  const { button, click, document, fill, key, pane, requests } = await openWorkspaces(t, { default: null, directories: [] }, {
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

test('Workspaces shows the repository and saves project and workspace links using IDs only', async t => {
  const project = { id: 'project-web', kind: 'repository', root: '/fixture/repo', name: 'Web', environmentIds: [web.id], revision: 2 }
  const workspace = { id: 'workspace-web', name: 'Team', projectIds: [project.id], revision: 4 }
  const { button, click, fill, pane, requests } = await openWorkspaces(t, {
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

test('an unavailable default keeps the conversation hint even when a manual project references a registered folder', async t => {
  const { button, click, fill, pane } = await openWorkspaces(t, { directories: [notes],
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

test('Workspaces follows the Host picker on each open and keeps the saved folder after cancellation', async t => {
  const options = { default: { root: web.root, environmentId: web.id }, directories: [web], picker: 'native' }
  const { click, document, findButton, key, pane, requests } = await openWorkspaces(t, options, {
    'workspace-list': () => ({ projects: [], workspaces: [] }),
    'directory-pick': () => null,
    'directory-list': ({ path }) => ({ path, entries: [], crumbs: [] }),
  })
  const trigger = pane.querySelector('button[aria-label^="Default work folder:"]')
  const menu = () => document.getElementById(trigger.getAttribute('aria-controls'))
  await click(trigger)
  assert.equal(findButton('Browse folders…', menu()), undefined)
  await click(findButton('Choose a folder…', menu()))
  assert.equal(trigger.title, web.root)

  options.picker = 'browse'
  await click(trigger)
  assert.equal(findButton('Choose a folder…', menu()), undefined)
  await click(findButton('Browse folders…', menu()))
  assert.equal(requests.find(request => request.endpoint === 'directory-list').payload.path, web.root)
  await key(document.activeElement, 'Escape')

  options.picker = null
  await click(trigger)
  assert.equal(findButton('Browse folders…', menu()), undefined)
  assert.equal(findButton('Choose a folder…', menu()), undefined)
  assert.ok(findButton('Enter a path…', menu()))
  assert.equal(requests.filter(request => request.endpoint === 'directory-pick').length, 1)
  assert.equal(requests.some(request => ['directory-register', 'directory-default-save'].includes(request.endpoint)), false)
})

test('Workspaces lets a user choose the missing default folder before starting a conversation', async t => {
  let folder = null
  const { click, document, findButton, key, requests } = await mountProduct(t, { responses: {
    'directory-options': () => ({ default: folder, directories: [notes] }),
    'directory-register': ({ path }) => {
      assert.equal(path, notes.root)
      return notes
    },
    'directory-default-save': ({ environmentId, expectedRevision }) => {
      assert.equal(environmentId, notes.id)
      assert.equal(expectedRevision, 0)
      folder = { environmentId, root: notes.root, revision: 1 }
      return folder
    },
    'workspace-list': () => ({ projects: [], workspaces: [] }),
  } })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group="workspaces"]'))
  const pane = document.querySelector('[data-part="workspaces"]')
  const picker = pane.querySelector('button[aria-label^="Default work folder:"]')
  const notice = pane.querySelector('.bt-ps-notice[data-tone="warn"]')
  assert.equal(notice.textContent, hint)
  assert.ok(picker.compareDocumentPosition(notice) & document.defaultView.Node.DOCUMENT_POSITION_FOLLOWING)
  await key(picker, 'ArrowDown')
  const menu = document.getElementById(picker.getAttribute('aria-controls'))
  await click(menu.querySelector(`[title="${notes.root}"]`))
  assert.equal(picker.title, notes.root)
  assert.equal(pane.textContent.includes(hint), false)
  assert.equal(requests.filter(({ endpoint }) => endpoint === 'directory-default-save').length, 1)
  assert.equal(requests.some(({ endpoint }) => endpoint === 'main-conversation-create'), false)
  await click(document.querySelector('[data-group="account"]'))
  await click(document.querySelector('[data-target="general"]'))
  assert.equal(document.querySelector('[data-part="general"] .bt-folder-trigger').title, notes.root)
})

const remote = { id: 'server', kind: 'remote', deviceId: 'node', deviceIncarnation: 'first', label: 'Build host',
  pairedAt: 10, root: '/work/release' }

test('an old unpinned project link cannot silently adopt a remote device using the same ID', async t => {
  const project = { id: 'project-old', name: 'Old', revision: 1, environmentIds: [remote.id] }
  const { button, click, pane, requests } = await openWorkspaces(t, { directories: [] }, {
    'workspace-list': () => ({ projects: [project], workspaces: [], targets: [{ ...remote, status: 'available' }] }),
    'workspace-project-save': input => ({ ...project, revision: 2, environmentIds: input.environmentIds }),
  })
  const edit = button('Edit project Old')
  assert.match(edit.closest('.bt-set-row').textContent, /Device changed/u)
  await click(edit)
  const link = pane.querySelector('[aria-label="Linked folders"] input')
  assert.equal(link.checked, true)
  await click(link)
  assert.equal(link.disabled, true)
  await click(button('Save changes'))
  assert.deepEqual(requests.find(item => item.endpoint === 'workspace-project-save').payload.environmentIds, [])
  await click(button('Edit project Old'))
  assert.equal(pane.querySelector('[aria-label="Linked folders"] input').disabled, false)
})

test('Workspaces links a remote by ID, edits source references and clears the default when unlinking its project', async t => {
  const github = { kind: 'github', name: 'owner/repo', id: 'github-id', sourceInstanceId: 'github:owner/repo' }
  const thread = { kind: 'im', name: 'slack', threadId: 'im-thread:1234567890', id: 'thread-id', unavailable: true }
  const project = { id: 'project-web', name: 'Web', revision: 1, environmentIds: [web.id], sources: [thread] }
  const workspace = { id: 'workspace-team', name: 'Team', revision: 3, projectIds: [project.id] }
  const { button, click, fill, pane, requests } = await openWorkspaces(t, { directories: [web] }, {
    'workspace-list': () => ({ projects: [project], workspaces: [workspace], sourceOptions: [github],
      targets: [{ ...remote, status: 'offline' }] }),
    'workspace-project-save': input => ({ ...project, environmentIds: input.environmentIds,
      revision: 2, remoteLinks: [remote], sources: [github] }),
    'workspace-save': input => ({ ...workspace, revision: input.expectedRevision + 1, projectIds: input.projectIds,
      defaultProjectId: input.defaultProjectId, sources: input.sources.map(source => ({ ...source, id: 'guide' })) }),
  })
  await click(button('Edit project Web'))
  const folders = pane.querySelector('[aria-label="Linked folders"]')
  assert.match(folders.textContent, /Build host.*\/work\/release.*Offline/u)
  await click(folders.querySelectorAll('input')[1])
  const sources = pane.querySelector('[aria-label="Linked sources"]')
  assert.match(sources.textContent, /slack.*Unavailable/u)
  for (const checkbox of sources.querySelectorAll('input[type="checkbox"]')) await click(checkbox)
  await click(button('Save changes'))
  const saved = requests.find(request => request.endpoint === 'workspace-project-save').payload
  assert.deepEqual(saved.environmentIds, [web.id, remote.id])
  assert.deepEqual(saved.sources, [github.id])
  assert.equal(saved.remoteLinks, undefined)
  await click(button('Edit workspace Team'))
  const select = pane.querySelector('button[aria-label^="Default project:"]')
  await chooseMenu(select, project.id, click)
  assert.equal(select.dataset.value, project.id)
  await click(button('Add knowledge base'))
  await fill(pane.querySelector('[aria-label="Knowledge base name"]'), 'Runbook')
  await fill(pane.querySelector('[aria-label="Knowledge base ID or HTTPS link"]'), 'release-guide')
  await click(button('Save changes'))
  const saves = () => requests.filter(request => request.endpoint === 'workspace-save').map(request => request.payload)
  assert.equal(saves()[0].defaultProjectId, project.id)
  assert.deepEqual(saves()[0].sources, [{ kind: 'knowledge', name: 'Runbook', reference: 'release-guide' }])
  assert.match(button('Edit workspace Team').closest('.bt-set-row').textContent, /Default project.*Runbook/u)
  await click(button('Edit workspace Team'))
  await click(button('Remove knowledge base'))
  await click(pane.querySelector('[aria-label="Linked projects"] input'))
  await click(button('Save changes'))
  assert.equal(saves()[1].defaultProjectId, null)
  assert.deepEqual(saves()[1].sources, [])
  assert.deepEqual(saves()[1].projectIds, [])
})

test('Main sends the chosen workspace target and keeps a replaced device visible until the user clears it', async t => {
  const local = { ...web, kind: 'local', label: 'web', status: 'available' }
  const project = { id: 'project-web', name: 'Web', environmentIds: [local.id, remote.id], remoteLinks: [remote] }
  const workspace = { id: 'workspace-team', name: 'Team', projectIds: [project.id], defaultProjectId: project.id }
  let pairedAt = remote.pairedAt
  const { click, document, fill, key, requests } = await mountProduct(t, { responses: {
    'directory-options': () => ({ default: { root: web.root, environmentId: web.id }, directories: [web] }),
    'execution-options': () => ({ policy: { defaultTarget: 'local-only' }, environments: [{ ...local, eligible: true },
      { ...remote, id: 'another', eligible: true }, { ...remote, eligible: false }] }),
    'workspace-list': () => ({ projects: [project], workspaces: [workspace], targets: [local, { ...remote, pairedAt, status: 'offline' }] }),
    send: input => ({ messageId: input.commandId, status: 'completed' }),
  } })
  const trigger = () => document.querySelector('.bt-main-composer button[aria-label^="Execution location:"]')
  const sidebarDirectory = () => document.querySelector('nav[aria-label="Work navigation"] button[aria-label^="Work directory:"]')
  const choices = () => [...document.querySelectorAll('[role="menu"][aria-label="Execution location"]:not([inert]) [role="menuitemradio"]')]
  const choice = text => choices().find(item => item.textContent.includes('Team / Web') && item.textContent.includes(text))
  assert.equal(sidebarDirectory().title, web.root)
  await key(trigger(), 'ArrowDown')
  assert.equal(choices().filter(item => item.title === web.root).length, 2)
  assert.match(choice(web.root).textContent, /Default project/u)
  assert.match(choice(remote.root).textContent, /Offline/u)
  await click(choice(web.root))
  assert.equal(sidebarDirectory(), null)
  await click(trigger())
  await click(choice(remote.root))
  assert.match(trigger().textContent, /Build host/u)
  assert.match(document.querySelector('.bt-main-location [role="status"]').textContent, /Offline · work will wait for this device/u)
  assert.equal(document.querySelector('.bt-main-composer input[type="file"]'), null)
  assert.equal(sidebarDirectory(), null)
  await fill(document.querySelector('.bt-main-composer textarea'), 'Check this target.')
  await click(document.querySelector('.bt-main-composer button[type="submit"]'))
  const sent = requests.find(request => request.endpoint === 'send').payload
  assert.equal(sent.workspaceId, workspace.id)
  assert.equal(sent.projectId, project.id)
  assert.equal(sent.environmentId, remote.id)
  assert.equal(sent.target, 'remote-only')
  assert.equal(sent.waitFor, 'accepted')
  assert.equal(sent.sources, undefined)
  assert.equal(sidebarDirectory().title, web.root)
  assert.equal(trigger().title, web.root)
  await click(trigger())
  await click(choice(remote.root))
  pairedAt += 1
  await click(trigger())
  assert.match(document.querySelector('.bt-main-location [role="status"]').textContent, /Device changed/u)
  assert.equal(sidebarDirectory(), null)
  assert.equal(choice('Device changed').disabled, true)
  await fill(document.querySelector('.bt-main-composer textarea'), 'Keep this draft.')
  assert.equal(document.querySelector('.bt-main-composer button[type="submit"]').disabled, true)
  await click(choices().find(item => item.textContent.includes('Instance default')))
  assert.equal(document.querySelector('.bt-main-composer textarea').value, 'Keep this draft.')
  assert.equal(document.querySelector('.bt-main-composer button[type="submit"]').disabled, false)
  assert.equal(trigger().title, web.root)
  assert.equal(sidebarDirectory().title, web.root)
  assert.equal(document.querySelectorAll('.bt-main-composer button[aria-haspopup="menu"]').length, 1)
  assert.equal(requests.filter(item => item.endpoint === 'send').length, 1)
})
