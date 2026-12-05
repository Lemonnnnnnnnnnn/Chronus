/** 能解析就解析，不能就返回 undefined（缓存里存的是我们自己写进去的 JSON） */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/**
 * 从模型返回的正文里取出 JSON 对象。
 * 接口只保证「是个 JSON」，不保证没有多余的话：允许外面裹一层 ```json 代码块，或者前后带几句说明。
 */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1]
  const candidate = (fenced ?? text).trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) throw new SyntaxError('response has no JSON object')
  return JSON.parse(candidate.slice(start, end + 1)) as unknown
}
