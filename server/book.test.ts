import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { BookQuestion } from '../shared/types'
import { getBookMark, guessedQids, listBook, questionStatus, setBookMark } from './book'
import { openAppDb, row } from './db'

function fixture() {
  const db = openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-book-')), 'app.db'))
  const session = db.prepare(
    "INSERT INTO sessions (id, subject, mode, scope_json, total, status, started_at, updated_at) VALUES (?, 'xingce', 'mixed', '{}', 3, 'done', ?, ?)",
  )
  const question = db.prepare(
    "INSERT INTO session_questions (session_id, qid, seq, module, category, qtype, has_image) VALUES (?, ?, ?, ?, ?, 'single', 1)",
  )
  const attempt = db.prepare(
    `INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, result, time_ms, timed_out, answered_at, updated_at)
     VALUES (?, ?, ?, ?, 'xingce', ?, ?, ?, ?, ?, ?, ?)`,
  )
  /** 答一道题：module/category 是作答记录上冗余的那份 */
  const answer = (id: string, sid: string, qid: string, seq: number, result: string, at: number, module = '资料分析', category = '增长', time = 60_000) =>
    attempt.run(id, sid, qid, seq, module, category, result, time, 0, at, at)
  return { db, session, question, answer }
}

/** 没答过的题到题库里查模块、大类 */
const meta = (qids: string[]) => new Map(qids.map((q) => [q, { module: '常识判断', category: '历史常识' }]))
const pick = (qs: BookQuestion[], qid: string) => {
  const q = qs.find((x) => x.qid === qid)
  assert.ok(q, `列表里没有 ${qid}`)
  return q
}
const flags = (q: BookQuestion) => [q.starred, q.inWrongBook, q.retired]

test('做错的题自动进错题本；答对不移出，手动移出才离开，再答错也不回来', () => {
  const { db, session, question, answer } = fixture()
  session.run('s1', 1, 1)
  question.run('s1', 'q1', 0)
  answer('a1', 's1', 'q1', 0, 'wrong', 10)

  assert.deepEqual(getBookMark(db, 'q1'), { qid: 'q1', starred: false, inWrongBook: true, retired: false, guessed: false })
  // 没答过、也没标记的题不在任何一边
  assert.deepEqual(getBookMark(db, 'q2'), { qid: 'q2', starred: false, inWrongBook: false, retired: false, guessed: false })

  // 后来在别的设备上做对了：还在错题本里，最近一次作答指向那一次
  session.run('remote', 2, 2)
  answer('a2', 'remote', 'q1', 2, 'correct', 20)
  let book = listBook(db, meta)
  assert.deepEqual(book.map((q) => q.qid), ['q1'])
  const q1 = pick(book, 'q1')
  assert.deepEqual(
    [flags(q1), q1.attempts, q1.correct, q1.wrongs, q1.module, q1.category],
    [[false, true, false], 2, 1, 1, '资料分析', '增长'],
  )
  // 别的设备创建的会话没有题目清单：题号按作答先后数
  assert.deepEqual([q1.last?.id, q1.last?.sessionId, q1.last?.position, q1.last?.result], ['a2', 'remote', 1, 'correct'])

  // 手动移出错题本：移出记的是时间点（注入时钟，好构造先后）
  const t0 = Date.now()
  assert.deepEqual(setBookMark(db, 'q1', 'xingce', { inWrongBook: false }, t0 + 10_000), { qid: 'q1', starred: false, inWrongBook: false, retired: false, guessed: false })
  assert.deepEqual(listBook(db, meta), [])
  const status = questionStatus(db)
  assert.deepEqual([...status.seen], ['q1'])
  assert.equal(status.wrong.size, 0)
  assert.equal(status.book.size, 0)

  // 移出之后又在另一组里答错一次（作答时间晚于移出）：自动回到错题本
  session.run('remote2', 3, 3)
  answer('a3', 'remote2', 'q1', 1, 'wrong', t0 + 20_000)
  const status2 = questionStatus(db)
  assert.equal(status2.wrong.size, 1)
  book = listBook(db, meta)
  assert.deepEqual(book.map((q) => q.qid), ['q1'])
  assert.equal(pick(book, 'q1').wrongs, 2)
  assert.equal(pick(book, 'q1').last?.id, 'a3')

  // 再移出：又列出去了（刚才那次答错早于新的移出时间）
  setBookMark(db, 'q1', 'xingce', { inWrongBook: false }, t0 + 30_000)
  assert.deepEqual(listBook(db, meta), [])
  assert.deepEqual(getBookMark(db, 'q1'), { qid: 'q1', starred: false, inWrongBook: false, retired: false, guessed: false })
  db.close()
})

test('收藏独立于错题：没答过也能收藏，移出错题本不影响收藏，取消收藏不留行', () => {
  const { db, session, answer } = fixture()

  // 答之前就点了收藏
  setBookMark(db, 'q9', 'xingce', { starred: true })
  assert.deepEqual(getBookMark(db, 'q9'), { qid: 'q9', starred: true, inWrongBook: false, retired: false, guessed: false })
  const q9 = pick(listBook(db, meta), 'q9')
  assert.deepEqual([flags(q9), q9.attempts, q9.wrongs, q9.last, q9.module, q9.category], [[true, false, false], 0, 0, null, '常识判断', '历史常识'])
  assert.deepEqual([...questionStatus(db).starred], ['q9'])
  assert.deepEqual([...questionStatus(db).book], ['q9'])

  // 收藏后在别的设备上答对了：收藏还在，也不进错题本
  session.run('remote', 2, 2)
  answer('a9', 'remote', 'q9', 0, 'correct', 5)
  assert.deepEqual(flags(pick(listBook(db, meta), 'q9')), [true, false, false])

  // 做错的题也收藏：两边都在
  answer('a1', 'remote', 'q1', 1, 'wrong', 6)
  setBookMark(db, 'q1', 'xingce', { starred: true })
  assert.deepEqual(getBookMark(db, 'q1'), { qid: 'q1', starred: true, inWrongBook: true, retired: false, guessed: false })
  // 移出错题本，收藏不受影响
  setBookMark(db, 'q1', 'xingce', { inWrongBook: false })
  assert.deepEqual(getBookMark(db, 'q1'), { qid: 'q1', starred: true, inWrongBook: false, retired: false, guessed: false })

  // 取消收藏：这道题没做错过、没停练，没有要记的东西，这一行删掉
  setBookMark(db, 'q9', 'xingce', { starred: false })
  assert.equal(row<{ deleted: number }>(db, "SELECT deleted FROM favorites WHERE qid = 'q9'")?.deleted, 1)
  const left = listBook(db, meta)
  assert.deepEqual(left.map((q) => q.qid), ['q1'])
  // q1 的收藏还在
  assert.deepEqual([...questionStatus(db).starred], ['q1'])
  db.close()
})

test('蒙对是答对题的标记：标了留在练习池，取消后不留行，别的标记互不影响', () => {
  const { db, session, answer } = fixture()

  // 标蒙对：行保留，进 questionStatus 的 guessed 集合
  setBookMark(db, 'q5', 'xingce', { guessed: true })
  assert.deepEqual(getBookMark(db, 'q5'), { qid: 'q5', starred: false, inWrongBook: false, retired: false, guessed: true })
  assert.deepEqual(guessedQids(db), ['q5'])
  assert.deepEqual([...questionStatus(db).guessed], ['q5'])
  assert.equal(row<{ deleted: number }>(db, "SELECT deleted FROM favorites WHERE qid = 'q5'")?.deleted, 0)

  // 之后又答对一次：标记粘住不自动消失，要不要取消由人决定
  session.run('s1', 1, 1)
  answer('a1', 's1', 'q5', 0, 'correct', 10)
  assert.equal(getBookMark(db, 'q5').guessed, true)

  // 同时收藏互不干扰；取消蒙对后收藏还在，行不删
  setBookMark(db, 'q5', 'xingce', { starred: true })
  setBookMark(db, 'q5', 'xingce', { guessed: false })
  assert.deepEqual(getBookMark(db, 'q5'), { qid: 'q5', starred: true, inWrongBook: false, retired: false, guessed: false })
  assert.equal(guessedQids(db).length, 0)
  assert.equal(questionStatus(db).guessed.size, 0)

  // 什么标记都不剩（也没做错过）：行删掉
  setBookMark(db, 'q5', 'xingce', { starred: false })
  assert.equal(row<{ deleted: number }>(db, "SELECT deleted FROM favorites WHERE qid = 'q5'")?.deleted, 1)
  db.close()
})

test('不再练习是独立的标记：两边都列出来、随时能恢复，组卷时不出', () => {
  const { db, answer } = fixture()
  answer('a1', 's1', 'q1', 0, 'wrong', 10)
  // 做错的题标停练：还在错题本里，只是不再出
  assert.deepEqual(setBookMark(db, 'q1', 'xingce', { retired: true }), { qid: 'q1', starred: false, inWrongBook: true, retired: true, guessed: false })
  assert.deepEqual(flags(pick(listBook(db, meta), 'q1')), [false, true, true])
  assert.deepEqual([...questionStatus(db).retired], ['q1'])

  // 没答过、两边都不在的题也可以停练（答题时点的）：列表里要能找回来
  setBookMark(db, 'q8', 'xingce', { retired: true })
  assert.deepEqual(getBookMark(db, 'q8'), { qid: 'q8', starred: false, inWrongBook: false, retired: true, guessed: false })
  assert.deepEqual(
    listBook(db, meta).map((q) => [q.qid, flags(q)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    [['q1', [false, true, true]], ['q8', [false, false, true]]],
  )

  // 恢复：q8 什么都不剩，这一行删掉；q1 还是错题
  setBookMark(db, 'q8', 'xingce', { retired: false })
  assert.deepEqual(listBook(db, meta).map((q) => q.qid), ['q1'])
  assert.equal(row<{ deleted: number }>(db, "SELECT deleted FROM favorites WHERE qid = 'q8'")?.deleted, 1)
  setBookMark(db, 'q1', 'xingce', { retired: false })
  assert.equal(questionStatus(db).retired.size, 0)
  assert.deepEqual([...questionStatus(db).wrong], ['q1'])

  // 停练和移出互不影响：移出错题本之后再停练，两个标记都在
  setBookMark(db, 'q1', 'xingce', { inWrongBook: false })
  assert.deepEqual(getBookMark(db, 'q1'), { qid: 'q1', starred: false, inWrongBook: false, retired: false, guessed: false })
  setBookMark(db, 'q1', 'xingce', { retired: true })
  assert.deepEqual(getBookMark(db, 'q1'), { qid: 'q1', starred: false, inWrongBook: false, retired: true, guessed: false })
  db.close()
})

test('没传的字段不动', () => {
  const { db } = fixture()
  setBookMark(db, 'q1', 'xingce', { starred: true, retired: true })
  setBookMark(db, 'q1', 'xingce', { retired: false })
  assert.deepEqual(getBookMark(db, 'q1'), { qid: 'q1', starred: true, inWrongBook: false, retired: false, guessed: false })
  setBookMark(db, 'q1', 'xingce', { retired: true })
  assert.deepEqual(getBookMark(db, 'q1'), { qid: 'q1', starred: true, inWrongBook: false, retired: true, guessed: false })
  // 旧语义的 state 列也在维护：收藏着就是 on（哪怕也停练着）
  assert.equal(row<{ state: string }>(db, "SELECT state FROM favorites WHERE qid = 'q1'")?.state, 'on')
  setBookMark(db, 'q1', 'xingce', { starred: true })
  assert.equal(row<{ state: string }>(db, "SELECT state FROM favorites WHERE qid = 'q1'")?.state, 'on')
  db.close()
})

test('作答记录里模块是空的，或者题库里也没这道题：不至于报错', () => {
  const { db, session, answer } = fixture()
  session.run('old', 1, 1)
  answer('a1', 'old', 'q1', 0, 'wrong', 10)
  db.prepare("UPDATE attempts SET module = NULL, category = NULL WHERE id = 'a1'").run()
  const q1 = pick(listBook(db, meta), 'q1')
  assert.deepEqual([q1.module, q1.category], ['常识判断', '历史常识'])
  assert.deepEqual(pick(listBook(db, () => new Map()), 'q1'), { ...q1, module: '', category: '' })
  db.close()
})

test('迁移后旧语义的标记能读成新的：收藏的没做错、移出的是错题；移出之后又做错会回来', () => {
  const { db, session, answer } = fixture()
  answer('a1', 's1', 'q1', 0, 'wrong', 10) // q1 做错过
  answer('a2', 's1', 'q2', 1, 'correct', 11) // q2 只做对过
  // 老版本写下的行：q1 被移出过（state=off），q2 被收藏过（state=on）。updated_at 当作移出/收藏的时刻
  for (const [qid, state] of [['q1', 'off'], ['q2', 'on']] as const) {
    db.prepare(
      "INSERT INTO favorites (qid, subject, created_at, updated_at, state, retired, starred, wrong_off) VALUES (?, 'xingce', 1, 100000, ?, 0, 0, 0)",
    ).run(qid, state)
  }
  // 模拟迁移 5 + 6 的回填（已在真库上跑过；测试库里手工补）
  db.exec(`
    UPDATE favorites SET starred = 1 WHERE deleted = 0 AND state = 'on' AND retired = 0 AND starred = 0 AND wrong_off = 0
      AND qid NOT IN (SELECT qid FROM attempts WHERE deleted = 0 AND result = 'wrong');
    UPDATE favorites SET wrong_off = 1, wrong_off_at = updated_at WHERE deleted = 0 AND state = 'off' AND starred = 0 AND wrong_off = 0
      AND qid IN (SELECT qid FROM attempts WHERE deleted = 0 AND result = 'wrong');
  `)
  assert.deepEqual(getBookMark(db, 'q1'), { qid: 'q1', starred: false, inWrongBook: false, retired: false, guessed: false })
  assert.deepEqual(getBookMark(db, 'q2'), { qid: 'q2', starred: true, inWrongBook: false, retired: false, guessed: false })

  // 移出之后又做错了一次（作答时间晚于移出时刻）：自动回到错题本
  session.run('later', 3, 3)
  answer('a3', 'later', 'q1', 2, 'wrong', 200000)
  assert.deepEqual(getBookMark(db, 'q1'), { qid: 'q1', starred: false, inWrongBook: true, retired: false, guessed: false })
  db.close()
})

test('多选、判断的题全系统默认不展示（HIDDEN_QTYPES）：做错了也不进错题本', () => {
  const { db, session, question, answer } = fixture()
  session.run('s1', 2, 2)
  question.run('s1', 'q1', 0)
  question.run('s1', 'q2', 1)
  answer('a1', 's1', 'q1', 0, 'wrong', 10)
  answer('a2', 's1', 'q2', 1, 'wrong', 20)
  // 把 q2 的作答题型改成多选（attempts.qtype 默认 single）
  db.prepare("UPDATE attempts SET qtype = 'multi' WHERE qid = 'q2'").run()
  const qids = listBook(db, meta).map((q) => q.qid)
  assert.deepEqual(qids, ['q1'])
  db.close()
})
