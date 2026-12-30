/**
 * 后端契约 —— **两端共用的那一份**。
 *
 * 结构和 `packages/i18n` 同一个物种：它是**新的最底层之一**，
 * **不依赖任何 workspace 包**，也不依赖任何运行时（没有 DOM、没有 RN）。
 *
 * 依赖方向：**`api` / `i18n` ← `ui` ← `platform` ← `apps/web`**，
 * 而 `apps/mobile` 直接依赖这两个底层包（它是 `apps/web` 的兄弟，
 * 不在 `platform` 那条链上 —— platform 是 web 形状的：TanStack Router、
 * react-dom、zustand、socket.io）。
 *
 * ── 契约和客户端**都**在这里 ──
 *
 * 一开始只共享契约、两端各写一份传输层，代价是实测出来的：
 * 「HTTP 200 + `code: 400` 被当成成功」那个坑**两端各有一份**
 * （见 `envelope.ts`），改一边不会修另一边。
 *
 * 现在传输层也收进来了（`client.ts` 的 `createApiClient`），平台差异全部
 * 走**注入**，包里一个 `if (platform)` 都没有：
 *
 * |            | web                          | mobile                       |
 * |------------|------------------------------|------------------------------|
 * | base URL   | `import.meta.env`（编译期）  | `serverStore`（运行时可改）  |
 * | token      | 内存（#138，加载时静默恢复） | `expo-secure-store` + 内存   |
 * | 语言       | app 层 `setApiLanguage()`    | `currentLanguage()` 直接读   |
 * | refresh    | cookie；桌面端注入主进程那份 | RN 自带 cookie jar           |
 * | 各自加的   | multipart 上传 / 字节下载    | 网络错误文案 i18n            |
 *
 * 小程序（`apps/miniprogram`）没有 `fetch` / XHR，另外注入 `fetch` / `Request` / `upload`（#447）。
 *
 * 共享的是：信封成败语义、`ApiError`、401 单飞刷新、`Accept-Language`、
 * 生成的接口类型、分页结构。
 *
 * ⚠️ 本包**仍然零 workspace 依赖** —— 所以 i18n 是注入的（`getLanguage`），
 * 不是 import 的。
 */
export { ApiError, UploadAbortedError, confirmsLogout, isEnvelope, type Envelope } from './errors'
export { NETWORK_STATUS, resolveEnvelope, type EnvelopeResult } from './envelope'
export type { PageData } from './page'
export {
  createApiClient,
  REFRESH_TIMEOUT_MS,
  type ApiClient,
  type ApiClientConfig,
  type Method,
  type RefreshOutcome,
  type SessionEnd,
  type UploadBody,
  type UploadFilePath,
  type UploadOptions,
  type UploadTransport,
} from './client'
export { isSessionEndReason, SESSION_END_MESSAGE, type SessionEndReason } from './session-end'
export { isPhoneNumber, normalizePhone, shouldReloadCaptcha, SMS_RESEND_SECONDS } from './login'
export type { ApiMethod, ApiMethods, Payload } from './types'
// 审批：两端共用的表单规则和进度轨道（#257 —— 原来两份手工同步）
export {
  evaluate,
  formRules,
  initialFormData,
  changeFormValue,
  isBlankDraft,
  activeFormData,
  formValueProblem,
  supportsDefault,
  visibleFormFields,
  editPatch,
  isEmpty,
  missingRequired,
  type Calc,
  type Cond,
  type CondOp,
  type FieldOption,
  type FieldType,
  type FormData,
  type FormField,
  type FormSchema,
} from './workflow-form'
export {
  forecastItems,
  progressItems,
  type ForecastAudience,
  type ProgressDetail,
  type ProgressForecastStep,
  type ProgressOptions,
  type Tone,
  type TrackItem,
  type TrackPerson,
  type TrackState,
} from './workflow-progress'

// 富文本正文 → 数据块。移动端和小程序共用一份：安全靠白名单输出，抄两份会漂移
export { parseRichText, resolveImageSrc, safeLinkHref, type Align, type Block, type Inline } from './rich-text'
export { createIdempotentSender } from './idempotent'

// 发起审批的草稿：AI 标记的取舍 + 保存排队。App 和小程序共用
export { draftSnapshot, keepUntouchedMarks, pendingMarks, restoreMarks, syncMarks } from './ai-marks'
export { createSerialQueue, persistDraft, type DraftIO, type Persisted } from './draft-save'

export * from './workflow-business'
export * from './workflow-directory'
export * from './workflow-send'
export * from './workflow-inbox'
export * from './workflow-edits'
export * from './workflow-photo'
