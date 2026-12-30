import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReasoningEffort } from '../../shared/effort'
import { AiError, parseModelList, upstreamError } from './client'
import { generateAiText, streamAiText } from './sdk'
import { extractJson } from './json'

function fakeFetch(handler: (init: RequestInit) => Response | Promise<Response>) {
  const calls: RequestInit[] = []
  const fetchImpl: typeof fetch = async (_input, init) => {
    calls.push(init ?? {})
    return handler(init ?? {})
  }
  return { fetchImpl, calls }
}

const json = (body: unknown) => new Response(JSON.stringify(body), {
  headers: { 'content-type': 'application/json' },
})
const config = (fetchImpl: typeof fetch, endpoint = 'https://open.bigmodel.cn/api/paas/v4/chat/completions') => ({
  apiKey: 'secret-key',
  endpoint,
  fetchImpl,
  reasoningEffort: 'high' as ReasoningEffort | null,
})

test('AI SDK 兼容 provider 保留 JSON、图像、鉴权和 effort 配置', async () => {
  const { fetchImpl, calls } = fakeFetch(() => json({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }] }))
  const text = await generateAiText(config(fetchImpl), {
    model: 'glm-test',
    json: true,
    messages: [
      { role: 'system', content: '输出 JSON' },
      { role: 'user', content: [
        { type: 'text', text: '读图' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
      ] },
    ],
  })
  assert.equal(text, '{"ok":true}')
  const request = calls[0]!
  assert.equal((request.headers as Record<string, string>).authorization, 'Bearer secret-key')
  const body = JSON.parse(request.body as string)
  assert.equal(body.model, 'glm-test')
  assert.deepEqual(body.thinking, { type: 'enabled' })
  assert.deepEqual(body.reasoning_effort, 'high')
  assert.deepEqual(body.response_format, { type: 'json_object' })
  assert.equal('max_tokens' in body, false)
  assert.equal(body.messages[1].content[1].image_url.url, 'data:image/png;base64,aGVsbG8=')
})

test('AI SDK 生成器按 provider 返回文本，流式接口逐块交付文本', async () => {
  const { fetchImpl: completeFetch, calls } = fakeFetch(() => json({
    choices: [{ finish_reason: 'stop', message: { content: '收到' } }],
  }))
  assert.equal(await generateAiText(config(completeFetch, 'https://api.example.com/v1/chat/completions'), {
    model: 'model-x', messages: [{ role: 'user', content: '你好' }],
  }), '收到')
  const body = JSON.parse(calls[0]!.body as string)
  assert.equal('thinking' in body, false)

  const chunks = [
    { choices: [{ index: 0, delta: { content: '第一段' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: '第二段' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  ]
  const { fetchImpl: streamFetch } = fakeFetch(() => new Response(
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  ))
  const streamed: string[] = []
  for await (const part of streamAiText(config(streamFetch), {
    model: 'glm-test', messages: [{ role: 'user', content: '说两段话' }],
  })) streamed.push(part)
  assert.deepEqual(streamed, ['第一段', '第二段'])
})

test('AI SDK 的服务错误映射保留可操作的错误类别', () => {
  const error = upstreamError(401, '{"error":{"code":"1003"}}')
  assert.equal(error.kind, 'auth')
  assert.equal(error.code, '1003')
  assert.equal(error.message, '这把 API Key 已过期，请到服务商的控制台重新生成一把')
  assert.equal(upstreamError(503, 'server error').kind, 'failed')
  assert.ok(error instanceof AiError)
})

test('parseModelList 兼容几种模型列表形状，去重并排序', () => {
  assert.deepEqual(parseModelList({ data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }] }), ['a', 'b'])
  assert.deepEqual(parseModelList([{ model: 'x' }, 'y', { id: 'z' }]), ['x', 'y', 'z'])
  assert.deepEqual(parseModelList({ data: [] }), [])
  assert.deepEqual(parseModelList('nope'), [])
})

test('JSON 结果仍能从 Markdown 代码块和前后解释中提取', () => {
  assert.deepEqual(extractJson('```json\n{"a": 1}\n```'), { a: 1 })
})

test('模型不认思考深度时整个 reasoning_effort 都不发；各家写法不同的地方由 provider 转换', async () => {
  const ok = () => json({ choices: [{ finish_reason: 'stop', message: { content: '收到' } }] })
  const bodyOf = async (cfg: ReturnType<typeof config>) => {
    const { fetchImpl, calls } = fakeFetch(ok)
    await generateAiText({ ...cfg, fetchImpl }, { model: 'm', messages: [{ role: 'user', content: '你好' }] })
    return JSON.parse(calls[0]!.body as string) as Record<string, unknown>
  }

  // null：不能调思考深度的模型，请求里没有这个字段（也不能是 null，有的服务会当成非法取值）
  const none = await bodyOf({ ...config(async () => ok()), reasoningEffort: null })
  assert.equal('reasoning_effort' in none, false)

  // OpenRouter：改成它自己的 reasoning.effort 写法，顶层的不留
  const router = await bodyOf(config(async () => ok(), 'https://openrouter.ai/api/v1/chat/completions'))
  assert.deepEqual(router.reasoning, { effort: 'high' })
  assert.equal('reasoning_effort' in router, false)

  // 智谱：选「不思考」就是把 thinking 关掉
  const off = await bodyOf({ ...config(async () => ok()), reasoningEffort: 'none' })
  assert.deepEqual(off.thinking, { type: 'disabled' })
  assert.equal(off.reasoning_effort, 'none')
})
