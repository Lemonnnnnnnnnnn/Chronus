import { useEffect, useRef, useState } from 'react'
import { Ban, Dices, Star } from 'lucide-react'
import type { BookMark } from '../../shared/types'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import styles from './BookMark.module.css'

/**
 * 一道题的收藏 / 停练 / 蒙对状态，以及改它们的动作。
 * 请求排队发：连点两下时，后发的一定后到，界面最后停在哪一步和服务器一致。
 */
export function useBookMark(qid: string | undefined, onError: (message: string) => void = () => {}) {
  const [mark, setMark] = useState<BookMark | null>(null)
  const markRef = useRef(mark)
  markRef.current = mark
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const errorRef = useRef(onError)
  errorRef.current = onError

  useEffect(() => {
    let cancelled = false
    setMark(null)
    if (!qid) return
    api.get<BookMark>(`/api/book/${encodeURIComponent(qid)}`).then(
      (m) => {
        if (!cancelled) setMark(m)
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [qid])

  const change = (patch: { starred?: boolean; inWrongBook?: boolean; retired?: boolean; guessed?: boolean }): void => {
    const current = markRef.current
    if (!qid || !current) return
    // 先按点到的样子显示，失败了再退回去
    setMark({ ...current, ...patch })
    const running = queue.current.then(async () => {
      try {
        const r = await api.put<{ mark: BookMark }>(`/api/book/${encodeURIComponent(qid)}`, patch)
        setMark(r.mark)
      } catch (err) {
        setMark(current)
        errorRef.current(describeError(err))
      }
    })
    queue.current = running.catch(() => {})
  }

  return {
    mark,
    toggle: () => change({ starred: !markRef.current?.starred }),
    retire: () => change({ retired: !markRef.current?.retired }),
    guess: () => change({ guessed: !markRef.current?.guessed }),
  }
}

/**
 * 题目上的标记开关：收藏、「不再练习」，以及答对之后才出现的「蒙对」。
 * 收藏的星星是实的；点了「不再练习」的题以后怎么组卷都不出；
 * 「蒙对」是答对但其实是猜的——留在练习池里继续出，手动取消才离开。
 */
export default function BookMarkButtons({
  mark,
  onToggle,
  onRetire,
  onGuess,
  guessable = false,
}: {
  mark: BookMark | null
  onToggle: () => void
  onRetire: () => void
  /** 传了才渲染「蒙对」按钮（配合 guessable：答对的题才有得标） */
  onGuess?: () => void
  guessable?: boolean
}) {
  return (
    <span className={styles.group}>
      <button
        type="button"
        className={`${styles.mark}${mark?.starred ? ` ${styles.on}` : ''}`}
        aria-pressed={mark?.starred ?? false}
        disabled={!mark}
        title={mark?.starred ? '已收藏，点击取消（快捷键 S）' : '收藏这道题（快捷键 S）'}
        onClick={onToggle}
      >
        <Star size={13} strokeWidth={1.75} fill={mark?.starred ? 'currentColor' : 'none'} aria-hidden />
        <span className={styles.text}>{mark?.starred ? '已收藏' : '收藏'}</span>
      </button>
      <button
        type="button"
        className={`${styles.mark}${mark?.retired ? ` ${styles.on}` : ''}`}
        aria-pressed={mark?.retired ?? false}
        disabled={!mark}
        title={mark?.retired ? '已标记不再练习，点击恢复' : '以后不再出这道题'}
        onClick={onRetire}
      >
        <Ban size={13} strokeWidth={1.75} aria-hidden />
        <span className={styles.text}>{mark?.retired ? '已停练' : '不再练习'}</span>
      </button>
      {onGuess && guessable && (
        <button
          type="button"
          className={`${styles.mark}${mark?.guessed ? ` ${styles.on}` : ''}`}
          aria-pressed={mark?.guessed ?? false}
          disabled={!mark}
          title={mark?.guessed ? '取消蒙对：不再重复出这道题' : '其实是蒙对的：留在练习池里继续出'}
          onClick={onGuess}
        >
          <Dices size={13} strokeWidth={1.75} aria-hidden />
          <span className={styles.text}>蒙对</span>
        </button>
      )}
    </span>
  )
}
