import { useEffect, useState } from 'react'
import type { SimilarQuestion } from '../../shared/types'
import { api } from '../lib/api'
import styles from './SimilarQuestions.module.css'

/**
 * 题目栏的「同类题」：和当前题挂着同一个自定义标签的其他题，共享标签多的在前。
 * 只在回看态（解析可见后）出现；加载中和没有同类题时整个小节都不画，题目栏不闪空块。
 * 点行默认做题（临时重练，不进作答记录）；本机答过的题行尾还有「解析」，跳到那次作答的回看。
 * onDrill / onReview 由页面接：地址都带 ?back= 指回当前题，看完能回来。
 */
export default function SimilarQuestions({
  qid,
  onDrill,
  onReview,
}: {
  qid: string | undefined
  onDrill: (qid: string) => void
  onReview: (item: SimilarQuestion) => void
}) {
  const [items, setItems] = useState<SimilarQuestion[] | null>(null)

  // 换题重取；失败也按「没有同类题」处理，不给回看添堵
  useEffect(() => {
    let cancelled = false
    setItems(null)
    if (!qid) return
    api.get<{ items: SimilarQuestion[] }>(`/api/questions/${encodeURIComponent(qid)}/similar`).then(
      (r) => {
        if (!cancelled) setItems(r.items)
      },
      () => {
        if (!cancelled) setItems([])
      },
    )
    return () => {
      cancelled = true
    }
  }, [qid])

  if (!qid || !items?.length) return null

  const markText = (q: SimilarQuestion): string =>
    q.lastResult === 'correct' ? '做对' : q.lastResult === 'wrong' ? '做错' : q.lastResult === 'timeout' ? '超时' : '未做'

  return (
    <section className={styles.root} aria-label="同类题">
      <div className={styles.head}>
        <span className="label">同类题</span>
        <span className={styles.hint}>挂着相同标签 · 点行做题</span>
      </div>
      <ul className={styles.list}>
        {items.map((q) => (
          <li key={q.qid} className={styles.row}>
            <button
              type="button"
              className={styles.item}
              title={q.sharedTags.length ? `重练这道题（共同标签：${q.sharedTags.join('、')}）` : '重练这道题'}
              onClick={() => onDrill(q.qid)}
            >
              <span
                className={`${styles.mark} ${q.lastResult === 'correct' ? styles.ok : q.lastResult === 'wrong' ? styles.bad : ''}`}
              >
                {markText(q)}
              </span>
              <span className={styles.stem}>{q.stem}</span>
              <span className={styles.meta}>{[q.region, q.year].filter(Boolean).join(' · ')}</span>
            </button>
            {/* 没做过的题没有解析可看（答过才给），只留做题一条路 */}
            {q.review && (
              <button
                type="button"
                className={styles.review}
                title="回看上次作答的解析"
                onClick={() => onReview(q)}
              >
                解析
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
