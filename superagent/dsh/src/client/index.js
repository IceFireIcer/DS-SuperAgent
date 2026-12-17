import { applyProduct } from './product.js'

export const inject = ['sessions', 'workspaces', 'uiWorkspace', 'uiConversation', 'uiSession', 'uiSession.sessionStatus',
  'slots', 'theme', 'layout', 'sidebarRight', 'sidebarRightTabs']

export function apply(ctx) {
  return applyProduct(ctx)
}
