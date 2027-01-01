type Resolve = (path: string) => Promise<{ mime?: string; bytes: string; name: string } | undefined>
interface Media { data: Buffer; name: string; mediaType?: string }
export function prepareOutboundReply(text: string, options: {
  resolveImage: Resolve; resolveFile: Resolve; maxBytes: number; maxFileBytes: number
}): Promise<{ text: string; images: Media[]; files: Media[] }>
