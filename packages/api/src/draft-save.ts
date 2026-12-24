import { syncMarks } from './ai-marks'

/**
 * 发起审批草稿的「存一次」和「排队」（App 和小程序的 `useDraftAutosave` 用）。
 * 请求由调用方注入，这里只管顺序和判断。测试在 `apps/mobile/tests/draft-save.test.mjs`
 */

type Values = Record<string, unknown>

export type DraftIO = {
  /** 服务端草稿现在的 `ai_filled`；没有草稿是 `null`。取失败就抛 */
  fetchMarks: () => Promise<readonly string[] | null>
  save: (form: Values, marks: string[]) => Promise<unknown>
  remove: () => Promise<unknown>
}

export type Persisted = {
  /** 实际存进去的标记（调用方拿它记「上次存的」） */
  marks: string[]
  /** 对过的服务端标记，交回去同步本地；`undefined` = 没对（没标记 / 删草稿 / 取失败） */
  server: readonly string[] | null | undefined
}

/**
 * 存一次草稿。
 *
 * - 全清空了：删草稿而不是存一份空的（否则下次打开是「已恢复你没提交的内容」+ 一张白表）
 * - 🔴 带着标记存之前先和服务端对一下（只删不加）：网页端可能已经核对掉了几项，原样存会把它们写回去（#500 评审）
 * - 🔴 **对不上（GET 失败）也照存，带本地标记**：最多让人多核对一次；不存的话这次的表单改动就丢了（#500 复审）
 */
export async function persistDraft(form: Values, marks: string[], blank: boolean, io: DraftIO): Promise<Persisted> {
  if (blank) {
    await io.remove()
    return { marks, server: undefined }
  }
  let server: readonly string[] | null | undefined
  let toSave = marks
  if (marks.length > 0) {
    try {
      server = await io.fetchMarks()
      toSave = syncMarks(marks, server)
    } catch {
      server = undefined
    }
  }
  await io.save(form, toSave)
  return { marks: toSave, server }
}

/**
 * 把保存排成一条链：后一次等前一次落地再发。
 *
 * 🔴 GET + PUT 可能超过防抖的 1.5 秒：不排队的话两次保存交叠，旧表单那次后到就把新表单盖掉；
 * 「等路上那次」（提交 / 清空前的 `stop()`）也只等得到最后一次（#500 复审）。
 * 链尾**从不 reject**：`idle()` 要被 `await`，前一次失败不能抛进提交流程（同 web `inflight`）
 */
export function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve()
  return {
    run(task: () => Promise<unknown>): Promise<void> {
      const next = tail.then(task).then(
        () => undefined,
        () => undefined,
      )
      tail = next
      return next
    },
    /** 等现在排着的全部落地 */
    idle(): Promise<void> {
      return tail
    },
  }
}
