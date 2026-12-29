import { t } from '@admin/i18n'

/** 微信的失败回调通常给 { errMsg }，不要把对象直接转成字符串。 */
export function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  if (typeof err === 'string' && err) return err
  if (err && typeof err === 'object' && 'errMsg' in err && typeof err.errMsg === 'string' && err.errMsg) return err.errMsg
  return t('未知错误')
}

export const isPickCancelled = (err: unknown) => /\bcancel(?:led|ed)?\b/i.test(errorText(err))
