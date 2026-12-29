import type { FormData } from './workflow-form'

/** 每个普通操作各自保留一份，仅存与默认值不同的选项。 */
export type ActionDraft = {
  opinion?: string
  users?: { id: string; name: string }[]
  node?: string
  task?: string
  resume?: boolean
  sign?: 'before' | 'after'
}

export function hasWorkflowChanges(
  patch: FormData,
  uploading: number,
  opinions: Record<string, string>,
  actions: Partial<Record<string, ActionDraft>>,
  picks: Record<string, string[]>,
  initial: Record<string, string[]>,
): boolean {
  // editPatch 已处理空值、数组和数字改回原值。
  if (uploading || Object.keys(patch).length || Object.values(opinions).some(Boolean)) return true
  if (Object.values(actions).some(d => d && (
    d.opinion || d.users?.length || d.node || d.task || d.resume || d.sign === 'after'
  ))) return true
  return Object.keys(initial).some(id => JSON.stringify(picks[id] ?? []) !== JSON.stringify(initial[id] ?? []))
}
