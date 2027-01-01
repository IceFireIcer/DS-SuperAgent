export const imPlatforms = ['feishu', 'dingtalk', 'wecom', 'qq', 'wechat', 'discord', 'slack', 'telegram'] as const
export type ImPlatform = typeof imPlatforms[number]

export interface ImBinding {
  workspaceId?: string
  mainId?: string
}

export interface ImPair extends ImBinding {
  pairId: string
  senderId: string
  conversationId: string
  chatType?: 'direct' | 'group'
  tenantKey?: string
}

export interface ImAddress extends ImPair {
  platform: ImPlatform
  accountId: string
  messageId: string
  appId?: string
  threadId?: string
  replyTo?: string
  replyUntil?: number
  actionId?: string
}

export interface ImAttachment {
  name: string
  contentType: string
  bytes: Uint8Array
}

export interface ImSendOptions {
  buttons?: { label: string; data: string }[]
  attachments?: ImAttachment[]
}

export interface ImSendProgress extends ImSendOptions {
  offset: number
  attachmentsSent: number
  confirmed(index: number, receipt?: string | number): Promise<void>
  mediaConfirmed(index: number, receipt: string): Promise<void>
}

export interface ImInbound extends ImAddress {
  addressing?: 'direct' | 'ambient'
  text: string
  attachments?: ImAttachment[]
}

export interface NativeImMessage extends Omit<ImInbound, 'platform' | 'accountId' | 'pairId' | 'workspaceId' | 'mainId'> {
  contextToken?: string
  contextTime?: number
}

export interface ImField {
  name: string
  label: string
  secret: boolean
}

export interface ImTransport {
  fetch?: typeof fetch
  socket?: (url: string) => WebSocket
  now?: () => number
}

export interface ImConnection {
  readonly account: string
  receive(hooks: ImReceiveHooks, signal: AbortSignal): Promise<void>
  send(address: Omit<NativeImMessage, 'text'>, text: string, key: string, signal: AbortSignal, options?: ImSendProgress): Promise<string>
  stop?(): void
}

export interface ImReceiveHooks {
  ready(account?: string): void | Promise<void>
  status?(state: 'connecting' | 'retrying' | 'attention', error?: string): void
  message(message: NativeImMessage): Promise<void>
  cursor(): Promise<string | undefined>
  checkpoint(cursor: string): Promise<void>
}

export interface ImAdapter {
  platform: ImPlatform
  fields: readonly ImField[]
  connect(credentials: Readonly<Record<string, string>>, signal: AbortSignal): Promise<ImConnection>
}
