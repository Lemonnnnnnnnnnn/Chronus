import type { DatabaseSync } from 'node:sqlite'
import type { AiConversation, AiConversationMessage } from '../../shared/types'
import { newId } from '../ids'
import { row, rows } from '../db'

interface ConversationRow {
  id: string
}

interface MessageRow {
  id: string
  seq: number
  role: 'user' | 'assistant'
  content: string
  created_at: number
}

export function getConversation(db: DatabaseSync, practiceSessionId: string, qid: string): AiConversation {
  const now = Date.now()
  db.prepare(`
    INSERT OR IGNORE INTO ai_sessions (id, practice_session_id, qid, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(newId(), practiceSessionId, qid, now, now)
  const session = row<ConversationRow>(db,
    'SELECT id FROM ai_sessions WHERE practice_session_id = ? AND qid = ?', practiceSessionId, qid)
  if (!session) throw new Error('AI conversation missing after creation')
  const messages = rows<MessageRow>(db,
    'SELECT id, seq, role, content, created_at FROM ai_messages WHERE ai_session_id = ? AND deleted = 0 ORDER BY seq', session.id)
  return {
    id: session.id,
    practiceSessionId,
    qid,
    messages: messages.map((message) => ({
      id: message.id,
      seq: message.seq,
      role: message.role,
      content: message.content,
      createdAt: message.created_at,
    })),
  }
}

export function saveConversationMessage(
  db: DatabaseSync,
  conversationId: string,
  message: Omit<AiConversationMessage, 'seq'>,
): void {
  const next = row<{ seq: number }>(
    db,
    'SELECT COALESCE(MAX(seq), -1) + 1 AS seq FROM ai_messages WHERE ai_session_id = ?',
    conversationId,
  )?.seq ?? 0
  db.prepare(`
    INSERT OR IGNORE INTO ai_messages (id, ai_session_id, seq, role, content, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(message.id, conversationId, next, message.role, message.content, message.createdAt, Date.now())
  db.prepare('UPDATE ai_sessions SET updated_at = ? WHERE id = ?').run(Date.now(), conversationId)
}

/** 重新生成：把某条提问之后生成的旧回答软删成墓碑（同步按 deleted + updated_at 合并），提问本身保留 */
export function deleteMessagesAfter(db: DatabaseSync, conversationId: string, afterSeq: number): void {
  db.prepare(
    'UPDATE ai_messages SET deleted = 1, updated_at = ? WHERE ai_session_id = ? AND seq > ? AND deleted = 0',
  ).run(Date.now(), conversationId, afterSeq)
  db.prepare('UPDATE ai_sessions SET updated_at = ? WHERE id = ?').run(Date.now(), conversationId)
}
