import remarkCjkFriendly from 'remark-cjk-friendly'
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
