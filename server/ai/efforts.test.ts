import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { GENERIC_EFFORTS, nearestEffort, toEfforts } from '../../shared/effort'
import { parseCatalog } from './catalog'
import { effortSupport, effortToSend, effortsFromRules } from './efforts'
import { migrate } from '../migrate'
import { registerAi } from '../routes/ai'
import type { ApiDeps } from '../routes'

const ZHIPU = 'https://open.bigmodel.cn/api/paas/v4'
const CODING = 'https://open.bigmodel.cn/api/coding/paas/v4'
const rules = (baseUrl: string, model: string) => effortsFromRules(baseUrl, model)

test('内置规则：智谱只有 GLM-5.2 及以上认 reasoning_effort，各型号认的档位不同', () => {
  for (const base of [ZHIPU, CODING, 'https://open.bigmodel.cn/api/paas/v4/']) {
    assert.deepEqual(rules(base, 'glm-5.4'), ['low', 'high', 'max'])
    assert.deepEqual(rules(base, 'GLM-5.3-Flash'), ['low', 'high', 'max'])
    assert.deepEqual(rules(base, 'glm-5.3-flashx'), ['low', 'high', 'max'])
    assert.deepEqual(rules(base, 'glm-5.2'), ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    // GLM-4.5 – 4.7、GLM-5 / 5.1 / 5V：只有 thinking 开关，调不了思考深度
    for (const m of ['glm-4.5', 'glm-4.6', 'glm-4.7', 'glm-4.5-air', 'glm-5', 'glm-5.1', 'glm-5v-turbo', 'glm-z1', 'glm-4-plus', 'glm-4-flash']) {
      assert.deepEqual(rules(base, m), [], m)
    }
  }
  // 没见过的新型号不硬猜
  assert.equal(rules(ZHIPU, 'glm-6'), null)
  assert.deepEqual(rules(ZHIPU, 'characterglm-4'), [])
})

test('内置规则：DeepSeek、OpenAI、Kimi、xAI', () => {
  assert.deepEqual(rules('https://api.deepseek.com', 'deepseek-v4-pro'), ['low', 'high', 'max'])
  assert.deepEqual(rules('https://api.deepseek.com', 'deepseek-flash'), ['low', 'high', 'max'])
  assert.equal(rules('https://api.deepseek.com', 'something-else'), null)

  const openai = (m: string) => rules('https://api.openai.com/v1', m)
  assert.deepEqual(openai('gpt-5'), ['minimal', 'low', 'medium', 'high'])
  assert.deepEqual(openai('gpt-5.1'), ['none', 'low', 'medium', 'high'])
  assert.deepEqual(openai('gpt-5.2'), ['none', 'low', 'medium', 'high'])
  assert.deepEqual(openai('gpt-5.4'), ['none', 'low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(openai('gpt-5-pro'), ['high'])
  assert.deepEqual(openai('o3'), ['low', 'medium', 'high'])
  assert.deepEqual(openai('o4-mini'), ['low', 'medium', 'high'])
  assert.deepEqual(openai('o1-mini'), [])
  // 不思考的 gpt-4 系列和没见过的新型号分不清：交给下一步
  assert.equal(openai('gpt-4o'), null)

  assert.deepEqual(rules('https://api.moonshot.cn/v1', 'kimi-k3.1-pro'), ['low', 'high', 'max'])
  assert.deepEqual(rules('https://api.moonshot.ai/v1', 'kimi-k2-thinking'), [])
  assert.deepEqual(rules('https://api.x.ai/v1', 'grok-4.7'), ['low', 'medium', 'high'])
  assert.equal(rules('https://example.com/v1', 'glm-5.4'), null)
  assert.equal(rules('not a url', 'glm-5.4'), null)
})

test('选的档位不支持时换成最接近的一档；一档都不认时是 null', () => {
  assert.equal(nearestEffort('high', ['low', 'high', 'max']), 'high')
  assert.equal(nearestEffort('max', ['none', 'low', 'medium', 'high']), 'high')
  assert.equal(nearestEffort('medium', ['low', 'high', 'max']), 'high')
  assert.equal(nearestEffort('minimal', ['low', 'high']), 'low')
  assert.equal(nearestEffort('xhigh', ['low', 'medium', 'high']), 'high')
  assert.equal(nearestEffort('none', ['minimal', 'low', 'high']), 'minimal')
  // 没说要哪一档：取离「中」最近的
  assert.equal(nearestEffort(undefined, ['low', 'high', 'max']), 'high')
  assert.equal(nearestEffort(undefined, ['none', 'low', 'medium', 'high']), 'medium')
  assert.equal(nearestEffort(null, ['low']), 'low')
  assert.equal(nearestEffort('high', []), null)

  // 未知来源时照用户选的发；已知来源按模型认的发，不能调的不发
  assert.deepEqual(
    [
      effortToSend('max', { efforts: [...GENERIC_EFFORTS], source: 'unknown' }),
      effortToSend('max', { efforts: ['low', 'high'], source: 'known' }),
      effortToSend('low', { efforts: [], source: 'known' }),
    ],
    ['max', 'high', null],
  )
})

test('模型列表的条目上带的参数说明：OpenRouter 和 xAI 的写法都认，列了参数却没有 reasoning 的是不能调', () => {
  const catalog = parseCatalog({
    data: [
      { id: 'openai/gpt-5', supported_parameters: ['tools', 'reasoning'], reasoning: { supported_efforts: ['high', 'low', 'minimal'] } },
      { id: 'x-ai/grok-4', supported_parameters: ['reasoning_effort', 'tools'], reasoning: { supported_efforts: ['low', 'high'] } },
      { id: 'meta/llama', supported_parameters: ['tools'] },
      { id: 'x-ai/grok-3', reasoning_effort: ['high', 'low'] },
      { id: 'qwen/qwen3', supported_parameters: ['reasoning'] },
      'plain/string-model',
      { model: 'bare-model' },
      { id: 'openai/gpt-5' },
    ],
  })
  assert.deepEqual(
    catalog.map((m) => [m.id, m.efforts]),
    [
      ['bare-model', null],
      ['meta/llama', []],
      ['openai/gpt-5', ['minimal', 'low', 'high']],
      ['plain/string-model', null],
      ['qwen/qwen3', null],
      ['x-ai/grok-3', ['low', 'high']],
      ['x-ai/grok-4', ['low', 'high']],
    ],
  )
  // 不认识的取值不要
  assert.equal(toEfforts(['ultra', 3, null]), null)
  assert.equal(toEfforts('low'), null)
})

test('按服务商 + 模型查支持的档位：结果有缓存；模型列表里带说明的服务商才去问', async () => {
  let calls = 0
  const models = {
    data: [
      { id: 'openai/gpt-5', supported_parameters: ['reasoning'], reasoning: { supported_efforts: ['low', 'high'] } },
      { id: 'meta/llama', supported_parameters: ['tools'] },
    ],
  }
  const fetchImpl: typeof fetch = async (input) => {
    calls++
    assert.equal(String(input), 'https://openrouter.ai/api/v1/models')
    return new Response(JSON.stringify(models), { headers: { 'content-type': 'application/json' } })
  }
  const deps = { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'key', fetchImpl }

  const first = await effortSupport({ ...deps, model: 'openai/gpt-5' })
  assert.deepEqual(first, { efforts: ['low', 'high'], source: 'provider' })
  assert.deepEqual(await effortSupport({ ...deps, model: 'meta/llama' }), { efforts: [], source: 'provider' })
  // 列表里没有的型号、没给说明的条目：这家没有内置规则，按未知处理
  assert.deepEqual(await effortSupport({ ...deps, model: 'nope/model' }), { efforts: [...GENERIC_EFFORTS], source: 'unknown' })
  assert.equal(calls, 1)

  // 内置规则查到的一直有效，也不去问服务商
  calls = 0
  assert.deepEqual(await effortSupport({ ...deps, model: 'glm-5.4', baseUrl: ZHIPU }), { efforts: ['low', 'high', 'max'], source: 'known' })
  assert.equal(calls, 0)

  // xAI：读得到模型列表就用列表里的，读不到时用内置的三档
  const xai: typeof fetch = async () => {
    calls++
    return new Response(JSON.stringify({ data: [{ id: 'grok-4.7', reasoning_effort: ['low', 'high', 'xhigh'] }] }), {
      headers: { 'content-type': 'application/json' },
    })
  }
  assert.deepEqual(await effortSupport({ baseUrl: 'https://api.x.ai/v1', model: 'grok-4.7', apiKey: 'k', fetchImpl: xai }), {
    efforts: ['low', 'high', 'xhigh'],
    source: 'provider',
  })
  const failing: typeof fetch = async () => {
    throw new TypeError('offline')
  }
  assert.deepEqual(await effortSupport({ baseUrl: 'https://api.x.ai/v1', model: 'grok-4.7-fast', apiKey: 'k', fetchImpl: failing }), {
    efforts: ['low', 'medium', 'high'],
    source: 'known',
  })

  // 没有密钥就不去问服务商
  calls = 0
  assert.deepEqual(await effortSupport({ baseUrl: 'https://openrouter.ai/api/v1', model: 'another/one', apiKey: null, fetchImpl }), {
    efforts: [...GENERIC_EFFORTS],
    source: 'unknown',
  })
  assert.equal(calls, 0)
})

test('GET /api/ai/efforts 按模型报支持的档位；不传模型是请求错误', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  db.prepare("INSERT INTO app_settings (key, value) VALUES ('ai.model', 'glm-5.4'), ('ai.effort', 'max')").run()
  const never: typeof fetch = async () => {
    throw new Error('不该去问服务商')
  }
  const deps = { db, banks: {}, secrets: { get: async () => null }, sync: { notify() {} }, fetchImpl: never } as unknown as ApiDeps
  const app = new Hono()
  registerAi(app, deps)
  const r = await (await app.request('/ai/efforts?model=glm-5.2')).json()
  assert.deepEqual(r, { model: 'glm-5.2', efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], source: 'known' })
  assert.equal((await app.request('/ai/efforts')).status, 400)
})
