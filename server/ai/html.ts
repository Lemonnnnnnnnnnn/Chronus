/**
 * 题库里的 HTML 很简单：只有 <p>、<br>、<u>、<b>、<img> 几种标签。
 * 发给模型前转成纯文本：段落换行、实体还原、图片换成 [图N] 占位（图片另行附上）。
 */
export interface HtmlText {
  text: string
  /** 图片地址，按出现的顺序 */
  images: string[]
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole: string, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[entity.toLowerCase()] ?? whole
  })
}

export function htmlToText(html: string): HtmlText {
  const images: string[] = []
  const text = decodeEntities(
    html
      .replace(/<img\b[^>]*\bsrc="([^"]*)"[^>]*>/gi, (_whole: string, src: string) => {
        images.push(src)
        return `[图${images.length}]`
      })
      // 图片缺失时导入脚本放的占位
      .replace(/<span\b[^>]*img-missing[^>]*>([\s\S]*?)<\/span>/gi, '$1')
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h\d)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
  return {
    text: text
      .split(/\n/)
      .map((line) => line.replace(/\s+/g, ' ').replace(/ +(?=[，。：；、！？）」』])/g, '').trim())
      .filter(Boolean)
      .join('\n'),
    images,
  }
}

/** 题库图片地址（/img/xingce/<文件名>）里的文件名；不是这个样子的地址返回 null */
export function imageFileName(src: string): string | null {
  const name = /^\/img\/[\w-]+\/([\w.-]+)$/.exec(src)?.[1]
  return name || null
}
