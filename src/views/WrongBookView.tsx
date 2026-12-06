import type { BookQuestion } from '../../shared/types'
import LibraryView from './LibraryView'

/** 错题本：做错过、没被移出的题。答对不会自动移出，行上可以手动移出、收藏、停练 */
export default function WrongBookView() {
  return (
    <LibraryView
      active="wrong"
      title="错题本"
      source="wrong"
      pick={(q) => (q.inWrongBook && !q.retired ? 'active' : q.retired && !q.starred ? 'retired' : null)}
      badge={(q: BookQuestion) => (q.wrongs ? `错 ${q.wrongs} 次${q.correct ? ` · 对 ${q.correct}` : ''}` : null)}
      emptyActive="这里还没有做错的题。做错会自动收进来，移出过的不会"
      emptyRetired="没有停练的错题"
      dismissable
    />
  )
}
