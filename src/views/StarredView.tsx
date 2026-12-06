import LibraryView from './LibraryView'

/** 收藏：手动打了星的题，答没答过都行 */
export default function StarredView() {
  return (
    <LibraryView
      active="starred"
      title="收藏"
      source="starred"
      pick={(q) => (q.starred ? (q.retired ? 'retired' : 'active') : null)}
      badge={(q) => (q.attempts ? `对 ${q.correct} / ${q.attempts}` : '还没作答过')}
      emptyActive="还没有收藏的题。答题时点题目右上角的星，或按 S"
      emptyRetired="没有停练的收藏题"
    />
  )
}
