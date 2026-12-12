import remarkCjkFriendly from 'remark-cjk-friendly'
import { createMathPlugin } from '@streamdown/math'
import type { CjkPlugin } from 'streamdown'

/**
 * Streamdown 的 cjk 插件槽：把 remark-cjk-friendly 前置到默认（gfm）管道之前。
 *
 * CommonMark 的强调边界（flanking）规则按西文「空格分词」设计：** 紧贴全角标点、
 * 另一侧是汉字时（**“通达”**指… 这种 LLM 最爱的写法）开不了也合不上，整段判成
 * 字面星号，编辑器序列化时再转义成 \*\* 越积越多。cjk-friendly 把汉字/假名/谚文
 * 当作词字符参与边界判定，这类粗体才能成立；编辑器（MilkDown）解析端挂了同一个
 * 扩展，两侧判读一致。
 *
 * 不能用 <Streamdown remarkPlugins={…}> 直接传——那个 prop 会整体替换默认管道，
 * gfm（表格/删除线）就没了；必须走 plugins.cjk 的 Before 槽位。
 */
export const cjkPlugin: CjkPlugin = {
  name: 'cjk',
  type: 'cjk',
  remarkPlugins: [],
  remarkPluginsBefore: [remarkCjkFriendly],
  remarkPluginsAfter: [],
}

/**
 * 数学公式渲染插件。remark-math 默认只认 $$…$$（块级），单 $ 是关着的（防美元金额误判）；
 * 但这里的内容几乎全来自 LLM 和笔记——笔记编辑器（Milkdown Crepe）一直就支持 $…$ 行内公式，
 * AI 追问也常输出数学，两边都得把单 $ 打开，否则编辑器里能显示的公式到预览端变字面文本。
 * 金额误判在公考中文内容里几乎不会出现，代价可接受。
 */
export const mathPlugin = createMathPlugin({ singleDollarTextMath: true })

/** 代码围栏和行内代码 span：里面的 \( \) 是讲解语法用的字面文本，不做定界符替换 */
const CODE_SEGMENT = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g

/**
 * 把 LLM 惯用的 \(…\) / \[…\] 公式定界符换成 remark-math 认的 $…$ / $$…$$。
 *
 * \( \) 在 LaTeX 里合法（LaTeX2e 推荐写法），但 remark-math 只认 $ 定界符，
 * 而 \( 会先被 CommonMark 转义规则吃掉反斜杠，公式退化成字面括号残骸，
 * 所以必须在进渲染器之前归一化。代码段不动，避免破坏讲解语法的字面示例。
 */
export function normalizeMathDelimiters(text: string): string {
  // split 带捕获组：奇数位是代码段（原样保留），偶数位才是要处理的正文
  return text
    .split(CODE_SEGMENT)
    .map((segment, index) => {
      if (index % 2 === 1) return segment
      return segment
        .replace(/\\\[([\s\S]*?)\\\]/g, (_, body: string) => `$$${body}$$`)
        .replace(/\\\(([^\n]*?)\\\)/g, (_, body: string) => `$${body}$`)
    })
    .join('')
}
