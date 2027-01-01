interface Chat {
  key: string
  kind: 'direct' | 'group'
  threadId?: string
  messageId?: string
  deliveryKey?: string
  contextToken?: string
  offset?: number
  confirmed?: (index: number, receipt?: string | number) => Promise<void>
}

export interface PlatformMessage {
  chat: Chat
  sender: { id: string }
  text?: string
  data?: string
  messageId?: string | number
  id?: string
  tenantKey?: string
  replyTo?: string | number
  quote?: { ids: string[]; text: string }
  ambient?: boolean
  mentioned?: boolean
  contextToken?: string
  contextTime?: number
  images?: { mediaType: string; data: string }[]
  files?: { name: string; data: Uint8Array }[]
}

interface PlatformMedia { name: string; mediaType: string; data: Uint8Array; document?: boolean }
interface Reply { messageId?: string | number }
export interface PlatformConnection {
  stop(): void
  send(chat: Chat, message: { text: string; buttons?: { label: string; data: string }[] }): Promise<Reply>
  sendImage?(chat: Chat, media: PlatformMedia): Promise<Reply>
  sendFile?(chat: Chat, media: PlatformMedia): Promise<Reply>
}

export interface PlatformState {
  offset?: number
  cursor?: string
  contextTokens?: Record<string, string>
  contextTokenTimes?: Record<string, number>
}

interface PlatformAdapter {
  fileMaxBytes?: number
  imageMaxBytes?: number
  connect(fields: Record<string, string>, env: {
    fetch: typeof fetch
    checkSocket(url: string): void
    WebSocket?: (new (url: string) => WebSocket) | undefined
    runtime: { get(): PlatformState; set(patch: PlatformState): Promise<void> }
  }, handlers: {
    onMessage(message: PlatformMessage): Promise<void>
    onAction(action: PlatformMessage): Promise<void>
    onStatus(status: { state: 'connecting' | 'ready' | 'retrying' | 'error'; account?: { id: string }; error?: string }): void
  }): PlatformConnection
}

export const adapters: Record<'feishu' | 'dingtalk' | 'wecom' | 'qq' | 'weixin' | 'discord' | 'slack' | 'telegram', PlatformAdapter>
