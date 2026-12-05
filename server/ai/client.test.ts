import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AiError, createAiClient } from './client'
import { extractJson } from './json'

/** 记下每次请求的假 fetch */
function fakeFetch(handler: (init: RequestInit) => Response | Promise<Response>) {
  const calls: RequestInit[] = []
  const fn: typeof fetch = async (_input, init) => {
    calls.push(init ?? {})
    return handler(init ?? {})
  }
  return { fn, calls }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const reply = (content: unknown, finishReason = 'stop') =>
  json(200, { choices: [{ finish_reason: finishReason, message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })

const base = { model: 'glm-test', messages: [{ role: 'user' as const, content: '你好' }], timeoutMs: 1000 }

test('请求带上 Bearer 密钥，要 JSON 时带 response_format，返回正文', async () => {
  const { fn, calls } = fakeFetch(() => reply('{"ok":true}'))
  const out = await createAiClient({ apiKey: 'secret-key', fetchImpl: fn }).complete({ ...base, json: true })
  assert.equal(out, '{"ok":true}')

  assert.equal(calls.length, 1)
  const init = calls[0]!
  assert.equal(init.method, 'POST')
  const headers = init.headers as Record<string, string>
  assert.equal(headers.authorization, 'Bearer secret-key')
  const body = JSON.parse(init.body as string)
  assert.equal(body.model, 'glm-test')
  assert.equal(body.stream, false)
  assert.deepEqual(body.response_format, { type: 'json_object' })
  assert.deepEqual(body.thinking, { type: 'enabled' })
  assert.equal(body.reasoning_effort, 'low')
})

test('不要 JSON 时不带 response_format', async () => {
  const { fn, calls } = fakeFetch(() => reply('收到'))
  await createAiClient({ apiKey: 'k', fetchImpl: fn }).complete({ ...base, reasoningEffort: 'high', maxTokens: 512 })
  const body = JSON.parse(calls[0]!.body as string)
  assert.equal('response_format' in body, false)
  assert.equal(body.reasoning_effort, 'high')
  assert.equal(body.max_tokens, 512)
})

test('智谱的业务错误码翻译成错误种类', async () => {
  const cases: [number, string, string][] = [
    [401, '1000', 'auth'],
    [401, '1003', 'auth'],
    [429, '1113', 'balance'],
    [429, '1305', 'busy'],
    [429, '1302', 'busy'],
    [403, '1220', 'denied'],
    [429, '1311', 'denied'],
    [400, '1301', 'invalid'],
  ]
  for (const [status, code, kind] of cases) {
    const { fn } = fakeFetch(() => json(status, { error: { code, message: '上游的原话' } }))
    await assert.rejects(
      createAiClient({ apiKey: 'k', fetchImpl: fn }).complete(base),
      (err: unknown) => err instanceof AiError && err.kind === kind && err.code === code,
      `${status}/${code} 应当归为 ${kind}`,
    )
  }
})

test('没有错误码时按 HTTP 状态归类；响应不是 JSON 也只看状态码', async () => {
  const { fn } = fakeFetch(() => new Response('<html>503</html>', { status:503 }))
  await assert.rejects(createAiClient({ apiKey: 'k', fetchImpl: fn }).complete(base), (e: unknown) => e instanceof AiError && e.kind === 'failed')
  const { fn: unauthorized } = fakeFetch(() => new Response('nope', { status: 401 }))
  await assert.rejects(createAiClient({ apiKey: 'k', fetchImpl: unauthorized }).complete(base), (e: unknown) => e instanceof AiError && e.kind === 'auth')
})

test('内容被安全策略拦截、没有正文、输出被截断，都算失败', async () => {
  const sensitive = fakeFetch(() => reply('', 'sensitive'))
  await assert.rejects(createAiClient({ apiKey: 'k', fetchImpl: sensitive.fn }).complete(base), (e: unknown) => e instanceof AiError && e.kind === 'invalid')
  const empty = fakeFetch(() => reply(null))
  await assert.rejects(createAiClient({ apiKey: 'k', fetchImpl: empty.fn }).complete(base), (e: unknown) => e instanceof AiError && e.kind === 'failed')
  const cut = fakeFetch(() => reply('{"approach": "被截断', 'length'))
  await assert.rejects(createAiClient({ apiKey: 'k', fetchImpl: cut.fn }).complete(base), (e: unknown) => e instanceof AiError && e.kind === 'failed')
})

test('等太久算超时，连不上算网络错误', async () => {
  const hanging: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted')
        err.name = 'AbortError'
        reject(err)
      })
    })
  await assert.rejects(
    createAiClient({ apiKey: 'k', fetchImpl: hanging }).complete({ ...base, timeoutMs: 20 }),
    (e: unknown) => e instanceof AiError && e.kind === 'timeout',
  )
  const offline: typeof fetch = async () => {
    throw new TypeError('fetch failed')
  }
  await assert.rejects(createAiClient({ apiKey: 'k', fetchImpl: offline }).complete(base), (e: unknown) => e instanceof AiError && e.kind === 'network')
})

test('从模型正文里取出 JSON：允许代码块和前后多余的话', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 })
  assert.deepEqual(extractJson('```json\n{"a": 1, "b": [2, 3]}\n```'), { a: 1, b: [2, 3] })
  assert.deepEqual(extractJson('好的，结果如下：\n{"a": {"b": "}"}}\n希望有帮助'), { a: { b: '}' } })
  assert.throws(() => extractJson('没有 JSON'))
})
