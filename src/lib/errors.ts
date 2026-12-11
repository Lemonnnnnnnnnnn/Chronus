import { ApiError } from './api'

const MESSAGES: Record<string, string> = {
  bank_not_ready: '题库还没装好，请到「设置 → 同步」里下载题库',
  no_questions: '这个范围里没有可出的题，换个范围试试',
  session_finished: '这组题已经结束了',
  already_answered: '这道题已经提交过了',
  not_in_session: '这道题不在这组题里',
  question_missing: '题库里找不到这道题，题库可能更新过',
  no_choice: '还没有选择答案',
  model_not_configured: '还没有选择模型，请到「设置 → AI 解析」里选择',
  not_found: '没有找到这条记录',
  unauthorized: '本地服务的令牌不对，请重启应用',
  no_reference_answer: '本题暂无参考答案，请先补充参考答案或选择「仅基于材料试评」',
  attempt_not_found: '找不到这次作答记录',
  ai_not_configured: '还没有配置 AI 接口，请先到「设置 → AI 解析」配置',
}

/** 把接口错误翻译成给用户看的一句话 */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    const body = err.body as { error?: unknown; message?: unknown } | null
    if (body && typeof body.message === 'string' && body.message.trim()) return body.message
    const code = body && typeof body.error === 'string' ? body.error : ''
    return MESSAGES[code] ?? `请求失败（${err.status}）`
  }
  if (err instanceof TypeError) return '连接不上本地服务'
  return err instanceof Error ? err.message : String(err)
}
