import type { SessionGroup } from '../../shared/types'
import { describeScope } from '../lib/config'
import { formatAgo } from '../lib/format'
import { useHashPath } from '../lib/router'
import listStyles from './QuestionList.module.css'

/** 题组格：一组已结束的练习，点进该组第 1 题回看。首页卡片、历史页预览共用。
 *  两行网格：第一行标题 + 「回看」，第二行题数 · 答对 · 时间；格子高度一致、宽窄随网格自动对齐 */
export default function GroupRow({ group }: { group: SessionGroup }) {
  const [, navigate] = useHashPath()
  const s = group.session
  const title = describeScope(s) || group.modules.slice(0, 3).join(' · ') || '混合练习'
  return (
    <button
      type="button"
      className={listStyles.groupRow}
      title="回到这一组的第 1 题回看"
      onClick={() => navigate(`/practice/${s.id}/1`)}
    >
      <span className={listStyles.groupRowTitle}>{title}</span>
      <span className={listStyles.groupRowGo}>回看 →</span>
      <span className={listStyles.groupRowMeta}>
        {s.total} 题 · 答对 <span className="num">{s.correct}</span> · {formatAgo(s.endedAt ?? s.startedAt)}
      </span>
    </button>
  )
}
