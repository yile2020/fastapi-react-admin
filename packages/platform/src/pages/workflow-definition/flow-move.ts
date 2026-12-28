import type { Branch, FlowModel, FlowNode, StartNode } from '../workflow/api'
import { findNode, moveBranch, walk } from '../workflow/flow-edit'
import { predecessors } from './route-preview'

type Slot = { group: string | null; owner: StartNode | FlowNode | Branch }

function slots(model: FlowModel) {
  const result = new Map<string, Slot>()
  function visit(owner: Slot['owner'], key: string, group: string | null) {
    result.set(key, { owner, group })
    const head = 'child' in owner ? owner.child : owner.next
    for (let n = head; n; n = n.next) {
      result.set(n.id, { owner: n, group })
      if (n.type === 'condition') {
        const condition = n
        condition.branches.forEach(b => visit(b, `${condition.id}:${b.id}`, condition.id))
      }
    }
  }
  visit(model.root, model.root.id, null)
  return result
}

function returnsValid(model: FlowModel) {
  let valid = true
  walk(model, n => {
    if (n.type !== 'approval') return
    for (const a of n.businessActions ?? []) {
      if (a.target === 'return' && !predecessors(model, n.id).some(p => p.id === a.targetNodeId)) valid = false
    }
  })
  return valid
}

export type Drop = { model: FlowModel; by?: number } | { reason: 'fixed' | 'same' | 'group' | 'layer' | 'return' | 'outside' }

/** 分支落在同组卡片上，单节点落在连线上。先断开原链再接回，绝不复制下一段或改写 ID。 */
export function moveCard(model: FlowModel, id: string, target: string): Drop {
  if (id.includes(':')) {
    const [group, branch] = id.split(':')
    const [other, to] = target.split(':')
    const node = findNode(model, group)
    if (node?.type !== 'condition' || other !== group) return { reason: 'group' }
    const fromIndex = node.branches.findIndex(b => b.id === branch)
    const toIndex = node.branches.findIndex(b => b.id === to)
    if (fromIndex < 0 || toIndex < 0) return { reason: 'outside' }
    if (node.branches[fromIndex].default || node.branches[toIndex].default) return { reason: 'fixed' }
    const by = toIndex - fromIndex
    if (!by) return { reason: 'same' }
    return { model: moveBranch(model, group, branch, by), by }
  }

  const next = structuredClone(model)
  const links = slots(next)
  const source = links.get(id)
  const dest = links.get(target)
  if (!source || !dest) return { reason: 'outside' }
  const item = source.owner
  if ('child' in item || item.type === 'condition' || item.type === 'start') return { reason: 'fixed' }
  if (source.group !== dest.group) return { reason: 'layer' }
  const holder = dest.owner
  const tail = 'child' in holder ? holder.child : holder.next
  if (holder === item || tail === item) return { reason: 'same' }
  walk(next, (node, replace) => {
    if (node === item) replace(item.next)
  })
  item.next = tail
  if ('child' in holder) holder.child = item
  else holder.next = item
  return returnsValid(next) ? { model: next } : { reason: 'return' }
}

/** Click targets are a preview only. Recheck against the live tree when committing. */
export function moveTargets(model: FlowModel, id: string) {
  const targets = new Map<string, string>()
  const links = slots(model)
  const source = links.get(id)
  if (!source) return targets
  for (const [key, { owner, group }] of links) {
    if (group !== source.group || !('model' in moveCard(model, id, key))) continue
    targets.set(key, 'type' in owner && owner.type === 'start' ? '' : owner.name)
  }
  return targets
}
