import type { Subject } from '../../shared/types'
import Sheet from '../components/Sheet'
import TagManager from '../components/TagManager'
import TopBar from '../components/TopBar'
import styles from './TagsView.module.css'

/**
 * 标签页（行测与申论共用，按 subject 严格隔离）：
 * 给题打的自由标签统一在这里改名、归类、删除（全局生效、随做题记录同步）。
 */
export default function TagsView({ subject = 'xingce' }: { subject?: Subject }) {
  return (
    <Sheet>
      <TopBar active="tags" subject={subject} />
      <main className={styles.body}>
        <section className={styles.card}>
          <TagManager key={subject} subject={subject} />
        </section>
      </main>
    </Sheet>
  )
}
