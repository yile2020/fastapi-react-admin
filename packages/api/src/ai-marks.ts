/**
 * 发起审批草稿上的「AI 填的、还没核对」标记（`wf_draft.ai_filled`，#111 第 3 条）。
 *
 * 移动端没有「AI 帮我填」，也没有逐项点「没问题」的按钮 —— 但网页端填了一半的草稿手机上能接着填（#224 2b），
 * 所以标记要**原样带着走**：
 *
 * - 🔴 保存草稿时把读到的标记写回去（去掉人改过的字段）。原来写死 `ai_filled: []`，手机上改一个字，
 *   自动保存就把服务端的标记清空，回到网页端「AI 填的，请核对」全没了，那些值看起来和人自己填的一样（#496）
 * - 🔴 还有没核对的就不让提交，提示去网页端核对（或者在手机上把那一项改过 —— 改了就算核对过，同 web）
 * - 🔴 去网页端核对完回来，本地那份标记是**进屏时**读的旧值：回前台 / 提交被拦时重拉一次草稿，只留服务端还在的
 *   （`syncMarks`，只删不加）；自动保存前也先和服务端求交集，不把网页端已经清掉的写回去（#500 评审）
 *
 * App 和小程序共用。不 import 任何东西：`apps/mobile/tests/ai-marks.test.mjs` 直接在 Node 里跑。
 */

type Values = Record<string, unknown>

/**
 * 恢复草稿时留哪些标记：和表单的初值同一个口径 —— 草稿里有这个字段、而且发起人现在能填（`editable`：在 schema 里、
 * 开始节点上不是 hidden / readonly）。🔴 只按 `id in initial` 的话，流程改版后变成只读 / 删掉的字段上的标记
 * 会一直拦着提交，而那一格在手机上改不了、网页端也画不出「没问题」（#500 评审）
 */
export function restoreMarks(
  marks: readonly string[] | null | undefined,
  initial: Values | null | undefined,
  editable: ReadonlySet<string>,
): string[] {
  if (!marks || !initial) return []
  return marks.filter((id) => typeof id === 'string' && id in initial && editable.has(id))
}

/** 人改了 AI 填的字段 = 核对过了，标记去掉。按 JSON 比（数组 / 对象值同 web） */
export function keepUntouchedMarks(marks: readonly string[], prev: Values, next: Values): string[] {
  const kept = marks.filter((id) => JSON.stringify(next[id]) === JSON.stringify(prev[id]))
  return kept.length === marks.length ? (marks as string[]) : kept
}

/**
 * 拦提交的那几项：只算现在能填的字段（`editable`），按显示条件不显示的除外 —— 画不出来 / 改不了的格子拦着，
 * 就是一张永远交不了的单（不显示的字段的值服务端也不存，同 web `pendingMarks`）
 */
export function pendingMarks(marks: readonly string[], inactive: ReadonlySet<string>, editable: ReadonlySet<string>): string[] {
  return marks.filter((id) => editable.has(id) && !inactive.has(id))
}

/**
 * 本地标记和服务端草稿当前的标记对一下：**只删不加**。
 *
 * - 服务端有草稿：留两边都有的（网页端点过「没问题」的去掉；本地已经改过、去掉了的也不会加回来）
 * - 服务端没有草稿（`null` / 取失败时调用方传 `undefined`）：原样不动 —— 确认不了的不替人当成核对过
 *
 * 没变就返回同一个数组（调用方据此判断要不要 setState）
 */
export function syncMarks(local: readonly string[], server: readonly string[] | null | undefined): string[] {
  if (!server) return local as string[]
  const keep = new Set(server)
  const next = local.filter((id) => keep.has(id))
  return next.length === local.length ? (local as string[]) : next
}

/**
 * 自动保存比的「内容」：表单和标记一起（同 web `useDraftAutosave`）。存完把它记成「上次存的」：
 * 存的时候和服务端对过、标记少了几个的话，记的是**实际存进去的**那份 —— 随后 state 同步成同一份，不会再白存一次
 */
export function draftSnapshot(form: Values, marks: readonly string[]): string {
  return JSON.stringify([form, marks])
}
