import { bootstrap, imgUrl } from './api'

/**
 * 笔记图片：上传（压缩 → POST /api/uploads）和 markdown 相对路径的渲染期解析。
 * 入库的 markdown 里写站内相对路径（/api/uploads/<名字>），不带令牌和端口——
 * 令牌每次启动都换、每台设备都不一样，只有渲染那一刻才知道正确的绝对地址。
 */

const UPLOAD_PREFIX = '/api/uploads/'

/** 是不是本应用上传的笔记图片路径 */
export function isUploadPath(url: string): boolean {
  return url.startsWith(UPLOAD_PREFIX)
}

/** 相对路径 → 带接口地址和令牌的绝对地址（img 标签带不了请求头，令牌走 ?t=） */
export function resolveUploadPath(url: string): string {
  return isUploadPath(url) ? imgUrl(url) : url
}

/** markdown 源里的笔记图片路径换成绝对地址，给 Streamdown 这类直接吃文本的渲染器用 */
export function resolveNoteImages(markdown: string): string {
  return markdown.replace(/(!\[[^\]]*\]\()(\/api\/uploads\/[^)\s]+)(\))/g, (_m, before: string, p: string, after: string) =>
    `${before}${imgUrl(p)}${after}`,
  )
}

/** 大图压到这个边长以内；笔记里的图多是截图，压完的 webp 一般几十 KB，同步仓库里的体积就靠它管着 */
const MAX_SIDE = 1600
const QUALITY = 0.85

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

/** 解码 → 缩到边长上限 → 转 webp。gif 压了就不动了、svg 是矢量，原样上传 */
async function compress(file: File): Promise<Blob> {
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') return file
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas 2d context unavailable')
    ctx.drawImage(bitmap, 0, 0, w, h)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', QUALITY))
    if (!blob) throw new Error('canvas toBlob failed')
    return blob
  } finally {
    bitmap.close()
  }
}

/**
 * 压缩并上传一张笔记图片，返回写进 markdown 的相对路径。
 * 压不动（格式怪、解码失败）就传原图；不支持或上传失败抛错，交给编辑器提示。
 */
export async function uploadNoteImage(file: File): Promise<string> {
  let blob: Blob = file
  try {
    blob = await compress(file)
  } catch {
    // 用原图兜底
  }
  const ext = EXT[blob.type]
  if (!ext) throw new Error('只支持 png / jpg / webp / gif 图片')
  const b = await bootstrap()
  const form = new FormData()
  form.append('file', new File([blob], `image.${ext}`, { type: blob.type }))
  const res = await fetch(b.baseUrl + '/api/uploads', {
    method: 'POST',
    headers: b.token ? { 'x-chronus-token': b.token } : undefined,
    body: form,
  })
  if (!res.ok) throw new Error(`图片上传失败（HTTP ${res.status}）`)
  const saved = (await res.json()) as { url: string }
  return saved.url
}
