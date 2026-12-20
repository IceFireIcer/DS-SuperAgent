// The first start: where the app keeps its SuperAgent data, and the project an earlier start
// selected. The answers are kept in the app's own data.
import { app, dialog } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { isolationProblem, real, within } from './copy-tree.mjs'
import { userDshHomes } from './dsh-home.mjs'
import { installFolder } from './move-data.mjs'
import { pickDirectory } from './native-place.mjs'
import { DATA_DIRECTORY, PRODUCT_NAME, ensureWritableFolder, formerDataFolders } from './product.mjs'
import { profileHome } from './profile.mjs'

const TEXT = {
  en: {
    welcome: `Welcome to ${PRODUCT_NAME}`,
    places: (data, workspace) => `Data: ${data}${workspace ? `\nWorkspace: ${workspace}` : ''}`,
    absoluteFolder: 'Choose an absolute path for each folder.',
    folderMissing: folder => `${folder} is missing. Restore the location, choose another folder, or select Start to create it.`,
    folderUnavailable: folder => `Cannot write to ${folder}. Restore write access or choose another folder.`,
    locationsUnavailable: folder => `Cannot save locations in ${folder}. Restore write access and reopen the app.`,
    start: 'Start', change: 'Change…',
    pickData: `Folder for ${PRODUCT_NAME} data`, pickWorkspace: 'Folder for Main and Worker files',
    dataInWorkspace: 'The data folder cannot be inside the workspace.',
    workspaceInData: 'The workspace cannot be inside the data folder.',
    inDsh: 'Choose a folder outside personal DeepSeek Harness data.',
    inFormerData: 'Choose a folder outside data from previous product installs.',
    inProgram: 'Choose a folder outside the program folder: uninstalling removes it.',
    inDesktopData: 'Choose a folder separate from the desktop settings and browser data.',
    pickMove: `New folder for ${PRODUCT_NAME} data`,
    moveDrive: 'Choose a folder, not a whole drive.',
    moveNested: 'Choose a folder outside the current data folder.',
    moveWorkspace: 'The data folder and workspace cannot hold each other.',
    moveNotEmpty: 'Choose an empty folder or a new one.',
    moveConfirm: to => `Move ${PRODUCT_NAME}'s data to ${to}?`,
    moveDetail: from => `${PRODUCT_NAME} copies its data there and starts again. ${from} stays as it is; you can delete it once everything works.`,
    move: 'Move and restart', cancel: 'Cancel',
    reset: 'Reset app and clear data', resetQuestion: `Reset ${PRODUCT_NAME} on this computer?`,
    resetDetail: (home, desktop) => `This cannot be undone. The app will stop local work and restart setup. Project files and remote data are kept.\n\n${home}\nModels, credentials, sign-ins, paired devices, conversations, tasks, memory, automations and managed files.\n\n${desktop}\nSettings, browser data, caches, logs, internal backups and saved locations.`,
    resetAccess: 'The local desktop connection or its permissions changed. Reconnect and try again.',
    resetLocation: 'Could not verify the app data locations. Check the saved locations and make sure they are separate from your projects.',
    resetStop: 'Could not verify that the local Host stopped and released its files. Close other processes using this data and try again.',
    resetPending: 'Reset incomplete. Close other processes using these locations, check access and retry to finish clearing the remaining data.',
    moving: `Copying ${PRODUCT_NAME}'s data…`,
    starting: `Starting ${PRODUCT_NAME}…`,
    computerActive: 'SuperAgent is controlling this computer',
    computerApproval: app => `Allow the current Worker to use ${app}?`,
    computerApprovalDetail: (level, work, generation) => `Access: ${level}\nWork: ${work}\nAssignment: ${generation}\n\nThe approval expires after one minute. You can stop computer control from the tray.`,
    computerDeny: 'Deny', computerAllow: 'Allow once',
    computerReconcile: 'Clear the pending computer action?',
    computerReconcileDetail: (app, work) => `Input may have reached ${app}. Inspect its current state before clearing the block. This does not undo or replay input.\n\nWork: ${work}`,
    computerReviewed: 'I inspected the application',
    unread: 'Unread SuperAgent activity',
    locations: 'Desktop locations', closeLocations: 'Done', changeData: 'Move data…',
    moveInUse: 'Another DeepSeek Harness is using this data, so it was not moved. Close it, then try again.',
    moveFailed: message => `The data could not be copied: ${message}\n\n${PRODUCT_NAME} goes on with its data where it was.`,
    quit: 'Quit', tryAgain: 'Try again',
    notStarted: `${PRODUCT_NAME} could not start.`,
  },
  zh: {
    welcome: `欢迎使用 ${PRODUCT_NAME}`,
    places: (data, workspace) => `数据：${data}${workspace ? `\n工作区：${workspace}` : ''}`,
    absoluteFolder: '请为每个文件夹选择绝对路径。',
    folderMissing: folder => `${folder} 不存在。请恢复原位置、选择其他文件夹，或点击「开始使用」新建。`,
    folderUnavailable: folder => `无法写入 ${folder}。请恢复写入权限或选择其他文件夹。`,
    locationsUnavailable: folder => `无法在 ${folder} 保存位置设置。请恢复写入权限，然后重新打开应用。`,
    start: '开始使用', change: '更改位置…',
    pickData: `选择 ${PRODUCT_NAME} 的数据文件夹`, pickWorkspace: '选择存放 Main 与 Worker 文件的文件夹',
    dataInWorkspace: '数据文件夹不能放在工作区里面。',
    workspaceInData: '工作区不能放在数据文件夹里面。',
    inDsh: '请选择个人 DeepSeek Harness 数据以外的文件夹。',
    inFormerData: '请选择此前产品安装数据以外的文件夹。',
    inProgram: '请选择程序文件夹以外的位置：卸载时会删掉程序文件夹。',
    inDesktopData: '请选择与桌面设置和浏览器数据分开的文件夹。',
    pickMove: `选择 ${PRODUCT_NAME} 数据的新文件夹`,
    moveDrive: '请选择一个文件夹，不要选整个磁盘。',
    moveNested: '请选择现在的数据文件夹以外的位置。',
    moveWorkspace: '数据文件夹和工作区不能互相包含。',
    moveNotEmpty: '请选择一个空文件夹，或者新建一个。',
    moveConfirm: to => `把 ${PRODUCT_NAME} 的数据移到 ${to} 吗？`,
    moveDetail: from => `${PRODUCT_NAME} 会把数据复制过去，然后重新启动。${from} 会原样保留，确认一切正常后可以自己删掉。`,
    move: '移动并重启', cancel: '取消',
    reset: '重置应用并清除数据', resetQuestion: `要重置这台电脑上的 ${PRODUCT_NAME} 吗？`,
    resetDetail: (home, desktop) => `此操作无法撤销。应用将停止本机运行的任务，清除以下数据并重启，重新进入初始化流程。项目文件和远端数据会保留。\n\n${home}\n模型配置、凭据、登录信息、设备配对、会话、任务、记忆、自动化及托管文件。\n\n${desktop}\n偏好设置、浏览器数据、缓存、日志、内部备份和已保存的位置。`,
    resetAccess: '本机连接或操作权限已变化。请重新连接后再试。',
    resetLocation: '无法确认应用数据归属。请检查已保存的数据位置，并确认其与项目目录相互独立。',
    resetStop: '无法确认本机 Host 已停止并释放文件。请关闭占用数据的其他进程后重试。',
    resetPending: '重置尚未完成。请关闭占用以下位置的进程，检查访问权限后重试，继续清理剩余数据。',
    moving: `正在复制 ${PRODUCT_NAME} 的数据…`,
    starting: `正在启动 ${PRODUCT_NAME}…`,
    computerActive: 'SuperAgent 正在操控这台电脑',
    computerApproval: app => `允许当前 Worker 使用 ${app}？`,
    computerApprovalDetail: (level, work, generation) => `权限：${{ view: '只看', background: '后台操作', foreground: '前台控制' }[level]}\n工作：${work}\n执行代次：${generation}\n\n授权一分钟后失效，可随时在托盘停止操控。`,
    computerDeny: '拒绝', computerAllow: '仅允许本次',
    computerReconcile: '清除待核对的电脑操作？',
    computerReconcileDetail: (app, work) => `输入可能已送达 ${app}。请检查应用当前状态后再解除阻断。解除不会撤销或重放输入。\n\n工作：${work}`,
    computerReviewed: '我已检查应用',
    unread: '未读的 SuperAgent 活动',
    locations: '桌面数据位置', closeLocations: '完成', changeData: '移动数据…',
    moveInUse: '另一个 DeepSeek Harness 正在使用这份数据，所以没有移动。请先关掉它，再重试。',
    moveFailed: message => `数据没有复制成功：${message}\n\n${PRODUCT_NAME} 会继续使用原来位置的数据。`,
    quit: '退出', tryAgain: '重试',
    notStarted: `${PRODUCT_NAME} 没能启动。`,
  },
}
export const localeText = table => (app.getLocale().toLowerCase().startsWith('zh') ? table.zh : table.en)
export const text = () => localeText(TEXT)

const locationsFile = () => join(app.getPath('userData'), 'locations.json')

// A quit request while a first-run dialog is open stops the first run right after that dialog.
class Quit extends Error {}

async function ask(options, signal, owner) {
  const settings = { title: PRODUCT_NAME, noLink: true, ...options, signal }
  const { response } = await (owner ? dialog.showMessageBox(owner, settings) : dialog.showMessageBox(settings))
  // A quit that arrived while a synchronous macOS box was open gets to run first.
  await new Promise(resolve => setImmediate(resolve))
  if (signal.aborted) throw new Quit()
  return response
}

async function pick(title, current, signal, owner) {
  const path = await pickDirectory(dialog, owner, { title, defaultPath: existsSync(current) ? current : dirname(current), create: true })
  await new Promise(resolve => setImmediate(resolve))
  if (signal.aborted) throw new Quit()
  return path
}

// Moving data leaves the original profile behind. Only a saved or picked path may reopen it.
function suggestDataDir() {
  const base = join(homedir(), DATA_DIRECTORY)
  if (!existsSync(profileHome(base))) return base
  let suffix = 2
  while (existsSync(`${base}-${suffix}`)) suffix++
  return `${base}-${suffix}`
}

export const programFolder = () => installFolder(app.getPath('exe'))

export function placeProblem(t, dataDir, workspace, { layout = true } = {}) {
  if (!isAbsolute(dataDir) || (workspace !== undefined && !isAbsolute(workspace))) return t.absoluteFolder
  const program = programFolder()
  const problem = isolationProblem(dataDir, workspace, {
    dshHomes: userDshHomes(),
    program: app.isPackaged ? program : undefined,
    formerData: formerDataFolders(app),
    layout,
  })
  if (problem === 'dataInWorkspace') return t.dataInWorkspace
  if (problem === 'workspaceInData') return t.workspaceInData
  if (problem === 'inDsh') return t.inDsh
  if (problem === 'inFormerData') return t.inFormerData
  if (problem === 'inProgram') return t.inProgram
  return undefined
}

/** Write the chosen places once the first run is finished; quitting before that asks again. */
export function saveLocations({ dataDir, workspace }) {
  const file = locationsFile()
  mkdirSync(dirname(file), { recursive: true })
  // A write that fails half way leaves the places that were there.
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ dataDir, workspace }, null, 2)}\n`)
  renameSync(`${file}.tmp`, file)
}

function checkLocations(t, dataDir, workspace, { saved = false } = {}) {
  let folder = dataDir
  try {
    const layoutProblem = placeProblem(t, dataDir, workspace, { layout: !saved })
    if (layoutProblem !== undefined) return layoutProblem
    const shellData = real(app.getPath('userData'))
    if ([dataDir, ...(workspace === undefined ? [] : [workspace])].map(real)
      .some(path => within(path, shellData) || within(shellData, path))) return t.inDesktopData
    const folders = [profileHome(dataDir), ...(workspace === undefined ? [] : [workspace])]
    for (folder of folders) {
      const problem = placeProblem(t, folder)
      if (problem !== undefined) return problem
      if (saved && !existsSync(folder)) return t.folderMissing(folder)
    }
    for (folder of folders) ensureWritableFolder(folder)
  } catch { return t.folderUnavailable(folder) }
  return undefined
}

/**
 * Where the app keeps its data, and the project an earlier start selected, asked at the first start.
 * A run on throwaway folders (DS_SUPERAGENT_HOME, for development and tests) asks nothing and copies nothing.
 * @returns {Promise<{ dataDir: string, workspace?: string, quit?: true }>}
 */
export async function chooseLocations(signal, owner) {
  const home = process.env.DS_SUPERAGENT_HOME
  if (home) {
    const workspace = process.env.DS_SUPERAGENT_WORKSPACE || undefined
    return { dataDir: home, ...(workspace === undefined ? {} : { workspace }) }
  }
  const t = text()
  const file = locationsFile()
  let selectedDataDir
  let workspace
  let problem
  if (existsSync(file)) {
    let saved
    try { saved = JSON.parse(readFileSync(file, 'utf8')) } catch {}
    if (typeof saved?.dataDir === 'string' && isAbsolute(saved.dataDir)
      && (saved.workspace === undefined || (typeof saved.workspace === 'string' && isAbsolute(saved.workspace)))) {
      selectedDataDir = saved.dataDir
      workspace = saved.workspace
      problem = checkLocations(t, selectedDataDir, workspace, { saved: true })
      if (problem === undefined) return { dataDir: selectedDataDir, ...(workspace === undefined ? {} : { workspace }) }
    }
  }
  try {
    for (;;) {
      const dataDir = selectedDataDir ?? suggestDataDir()
      const choice = await ask({ type: problem ? 'warning' : 'info', message: problem ?? t.welcome, detail: t.places(dataDir, workspace),
        buttons: [t.start, t.change, t.quit], defaultId: problem ? 1 : 0, cancelId: 2 }, signal, owner)
      if (choice !== 0 && choice !== 1) return { quit: true }
      if (choice === 1) {
        selectedDataDir = await pick(t.pickData, dataDir, signal, owner) ?? selectedDataDir
        if (workspace !== undefined) workspace = await pick(t.pickWorkspace, workspace, signal, owner) ?? workspace
        problem = undefined
        continue
      }
      if (selectedDataDir === undefined && existsSync(profileHome(dataDir))) continue
      problem = checkLocations(t, dataDir, workspace)
      if (problem !== undefined) continue
      try { saveLocations({ dataDir, workspace }) }
      catch { throw new Error(t.locationsUnavailable(dirname(file))) }
      return { dataDir, ...(workspace === undefined ? {} : { workspace }) }
    }
  } catch (error) {
    if (error instanceof Quit) return { quit: true }
    throw error
  }
}
