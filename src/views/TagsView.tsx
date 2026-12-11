import Sheet from '../components/Sheet'
import TagManager from '../components/TagManager'
import TopBar from '../components/TopBar'
import styles from './TagsView.module.css'

/**
 * 标签页：给题打的自由标签统一在这里改名、删除（全局生效、随做题记录同步）。
 * 打标在回看时的题目栏（出对错后点「标签」或按 T）；错题本、收藏、作答记录的侧栏按标签筛。
 */
export default function TagsView() {
  return (
    <Sheet>
      <TopBar active="tags" />
      <main className={styles.body}>
        <section className={styles.card}>
          <TagManager />
        </section>
      </main>
    </Sheet>
  )
}
