import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Hono } from 'hono'
import { migrate } from '../migrate'
import { registerAi } from './ai'
import { registerNotes } from './notes'
import type { ApiDeps } from './index'

test('AI 流式回复写入对应题目的会话，笔记按题目保存', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  db.exec(`
    INSERT INTO attempts (id, session_id, qid, seq, subject, result, updated_at)
    VALUES ('attempt', 'practice', 'question', 0, 'xingce', 'wrong', 1);
    INSERT INTO app_settings (key, value) VALUES ('ai.model', 'glm-5.4'), ('ai.effort', 'high');
  `)
  const bank = {
    ready: true,
    get: () => ({ module: '判断推理', category: '', qtype: 'single', stem: '题干', options: '[]', answer: 'A', analysis: '解析' }),
  }
  const requests: Record<string, unknown>[] = []
  const deps = {
    db, banks: { xingce: bank },
    secrets: { get: async () => 'test-key' },
    sync: { notify() {} },
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)))
      const chunks = [
        { choices: [{ index: 0, delta: { content: '第一段' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { content: '第二段' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]
      return new Response(chunks.map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  } as unknown as ApiDeps
  const app = new Hono()
  registerAi(app, deps)
  registerNotes(app, deps)
  const chat = await app.request('/ai/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'practice', qid: 'question', messages: [
      { id: 'user-1', role: 'user', parts: [{ type: 'text', text: '为什么？' }] },
    ] }),
  })
  assert.equal(chat.status, 200)
  const stream = await chat.text()
  assert.match(stream, /"delta":"第一段"/)
  assert.match(stream, /"delta":"第二段"/)
  assert.equal(requests[0].reasoning_effort, 'high')
  const history = await (await app.request('/ai/conversation?sessionId=practice&qid=question')).json()
  assert.deepEqual(history.messages.map(({ role, content }: { role: string; content: string }) => [role, content]), [
    ['user', '为什么？'], ['assistant', '第一段第二段'],
  ])

  const note = await app.request('/notes/question', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '我的笔记' }),
  })
  assert.equal(note.status, 200)
  assert.equal((await (await app.request('/notes/question')).json()).text, '我的笔记')
})
