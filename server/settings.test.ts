import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { migrate } from './migrate'
import type { ApiDeps } from './routes'
import { pendingLines } from './sync/records'
import { applyAiConfig, getAiConfig, getShenlunAiConfig } from './settings'

test('AI reasoning effort 持久化，旧配置使用 low 默认值，非法修改不写入', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const deps = { db, secrets: { async get() { return null }, async set() {}, async delete() {} } } as unknown as ApiDeps

  assert.equal(getAiConfig(db).effort, 'low')
  assert.deepEqual(await applyAiConfig(deps, {
    baseUrl: 'https://api.example.com/v1',
    model: 'study-model',
    effort: 'high',
  }), { ok: true })
  assert.equal(getAiConfig(db).effort, 'high')
  assert.equal(getAiConfig(db).endpoint, 'https://api.example.com/v1/chat/completions')

  assert.equal((await applyAiConfig(deps, {
    baseUrl: 'not a url',
    model: 'other-model',
    effort: 'max',
  })).ok, false)
  assert.equal(getAiConfig(db).model, 'study-model')
  assert.equal(getAiConfig(db).effort, 'high')
})

test('保存时按模型认的档位归一：不认的档位换成最接近的；不能调思考深度的模型原样留着', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const never: typeof fetch = async () => {
    throw new Error('内置规则查得到的型号不该联网')
  }
  const deps = { db, secrets: { async get() { return null }, async set() {}, async delete() {} }, fetchImpl: never } as unknown as ApiDeps

  // GLM-5.4 只认 low / high / max：medium 换成 high
  const baseUrl = 'https://open.bigmodel.cn/api/paas/v4'
  assert.equal((await applyAiConfig(deps, { baseUrl, model: 'glm-5.4', effort: 'medium' })).ok, true)
  assert.equal(getAiConfig(db).effort, 'high')
  // 换成别的模型时存着的档位对不上库里的老值、或者干脆不合法：退回 low
  db.prepare("UPDATE app_settings SET value = 'ultra' WHERE key = 'ai.effort'").run()
  assert.equal(getAiConfig(db).effort, 'low')

  // GLM-4.6 调不了思考深度：选的档位不动，换回支持的型号时还用得上
  assert.equal((await applyAiConfig(deps, { baseUrl, model: 'glm-4.6', effort: 'max' })).ok, true)
  assert.equal(getAiConfig(db).effort, 'max')
  // 没见过的新型号：不替用户改
  assert.equal((await applyAiConfig(deps, { baseUrl, model: 'glm-6', effort: 'medium' })).ok, true)
  assert.equal(getAiConfig(db).effort, 'medium')
  // 取值不合法的请求不写入
  assert.equal((await applyAiConfig(deps, { baseUrl, model: 'glm-5.4', effort: 'ultra' })).ok, false)
  assert.equal(getAiConfig(db).effort, 'medium')
})

test('AI 配置的每次保存都带着更新时间，能被同步层按记录捕获，主键是 key', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const deps = { db, secrets: { async get() { return null }, async set() {}, async delete() {} } } as unknown as ApiDeps

  assert.equal((await applyAiConfig(deps, { baseUrl: 'https://api.example.com/v1', model: 'study-model', effort: 'low' })).ok, true)
  const pending = pendingLines(db, 0).filter((l) => l.t === 'app_settings')
  assert.deepEqual(
    pending.map((l) => l.id).sort(),
    ['ai.baseUrl', 'ai.effort', 'ai.model'],
  )
  for (const l of pending) {
    assert.ok(l.u > 0, `记录 ${l.id} 没带更新时间`)
    assert.ok((l.c as { value: string }).value, `记录 ${l.id} 没带值`)
  }
})

test('申论专用模型与思考深度：未配时跟随通用配置，配置后独立生效并归一，清空回退', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const never: typeof fetch = async () => {
    throw new Error('内置规则查得到的型号不该联网')
  }
  const deps = { db, secrets: { async get() { return null }, async set() {}, async delete() {} }, fetchImpl: never } as unknown as ApiDeps
  const baseUrl = 'https://open.bigmodel.cn/api/paas/v4'

  assert.equal((await applyAiConfig(deps, { baseUrl, model: 'glm-5.3-flash', effort: 'low' })).ok, true)
  assert.deepEqual(getShenlunAiConfig(db), {
    baseUrl,
    endpoint: `${baseUrl}/chat/completions`,
    model: 'glm-5.3-flash',
    effort: 'low',
  })

  // 单独给申论配 glm-5.4 + medium（自动归一为 high），通用模型不受影响
  assert.equal(
    (await applyAiConfig(deps, { baseUrl, model: 'glm-5.3-flash', effort: 'low', shenlunModel: 'glm-5.4', shenlunEffort: 'medium' })).ok,
    true,
  )
  assert.equal(getAiConfig(db).model, 'glm-5.3-flash')
  assert.equal(getAiConfig(db).effort, 'low')
  assert.equal(getShenlunAiConfig(db).model, 'glm-5.4')
  assert.equal(getShenlunAiConfig(db).effort, 'high')

  // 清空申论专用模型后回退跟随通用配置
  assert.equal(
    (await applyAiConfig(deps, { baseUrl, model: 'glm-5.3-flash', effort: 'low', shenlunModel: '' })).ok,
    true,
  )
  assert.equal(getAiConfig(db).shenlunModel, null)
  assert.equal(getShenlunAiConfig(db).model, 'glm-5.3-flash')
})
