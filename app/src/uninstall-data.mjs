// The NSIS uninstaller runs this entry with the installed Electron in Node mode,
// before removing the application. The saved location is the only profile selector.
import { lstatSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { userDshHomes } from './dsh-home.mjs'
import { PRODUCT_NAME, formerDataPaths } from './product.mjs'
import { finishProductReset, inspectProductReset, queueProductReset, resetTargets } from './product-reset.mjs'

export function uninstallProductData(appData) {
  if (!isAbsolute(appData)) throw new Error('Expected an absolute application data folder.')
  const desktop = join(appData, PRODUCT_NAME)
  if (!lstatSync(desktop, { throwIfNoEntry: false })) return
  const protectedPaths = [...userDshHomes(), ...formerDataPaths(appData), dirname(process.execPath)]
  if (process.env.DS_SUPERAGENT_WORKSPACE) protectedPaths.push(process.env.DS_SUPERAGENT_WORKSPACE)
  const options = { desktop, protectedPaths, uninstall: true }
  let remaining = desktop
  try {
    if (finishProductReset(options)) return
    const plan = inspectProductReset(options)
    remaining = resetTargets(plan.dataDir, desktop)
    queueProductReset(plan, options)
    if (!finishProductReset(options)) throw new Error('The pending cleanup record is missing.')
  } catch (error) {
    error.remaining ??= remaining
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , appData, report] = process.argv
  if (process.platform !== 'win32' || !process.versions.electron || !report || !appData || !process.env.APPDATA
    || relative(process.env.APPDATA, appData) !== '') {
    process.exitCode = 1
  } else {
    try { uninstallProductData(appData) }
    catch (error) {
      process.exitCode = 1
      if (error.remaining) writeFileSync(report, error.remaining, { encoding: 'utf16le', flag: 'wx' })
    }
  }
}
