import type { SessionGroup } from '../../shared/types'
import { describeScope } from '../lib/config'
import { formatAgo, formatDuration } from '../lib/format'
import { useHashPath } from '../lib/router'
import listStyles from './QuestionList.module.css'

/** 题组格：一组已结束的练习，点进这组的小结回看。首页卡片、历史页预览共用。
 *  from 是来源记录页（作答记录等）：从记录里回看旧题组，小结的出口回那个记录页，不给「再来一组」。
 *  两行网格：第一行标题 + 「回看」，第二行题数 · 答对 · 平均用时 · 时间；格子高度一致、宽窄随网格自动对齐 */
export default function GroupRow({ group, from }: { group: SessionGroup; from?: 'wrong' | 'starred' | 'history' }) {
  const [, navigate] = useHashPath()
  const s = group.session
  const title = describeScope(s) || group.modules.slice(0, 3).join(' · ') || '混合练习'
  return (
    <button
      type="button"
      className={listStyles.groupRow}
      title="查看这一组的小结"
      onClick={() => navigate(`/practice/${s.id}${from ? `?from=${from}` : ''}`)}
    >
      <span className={listStyles.groupRowTitle}>{title}</span>
      <span className={listStyles.groupRowGo}>回看 →</span>
      <span className={listStyles.groupRowMeta}>
        {s.total} 题 · 答对 <span className="num">{s.correct}</span>
        {s.answered > 0 && <> · 平均 {formatDuration(Math.round(group.spentMs / s.answered))}</>} ·{' '}
        {formatAgo(s.endedAt ?? s.startedAt)}
      </span>
    </button>
  )
}
