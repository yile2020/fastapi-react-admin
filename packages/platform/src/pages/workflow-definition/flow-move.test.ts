import { describe, expect, it } from 'vitest'
import type { ConditionNode, FlowModel } from '../workflow/api'
import { addBranch, blankNode, EMPTY_MODEL, findNode, insertAfter, insertBranchHead } from '../workflow/flow-edit'
import { moveCard, moveTargets } from './flow-move'
import { sample } from './samples'

function move(model: FlowModel, id: string, to: string) {
  const result = moveCard(model, id, to)
  if ('reason' in result) throw Error(result.reason)
  return result.model
}

describe('flow canvas', () => {
  it.each(['approval', 'handle', 'fill', 'confirm', 'cc', 'data'] as const)(
    'moves just one %s, preserving unknown properties',
    (kind) => {
      const item = blankNode(kind)
      const tail = blankNode('data')
      const first = blankNode('cc')
      const extra = {
        assignee: { kind: 'initiator' },
        fieldPerms: { amount: 'editable' },
        requiredFields: ['amount'],
        businessStatus: 'working',
        businessActions: [{ id: 'done', name: 'Done', target: 'next', businessStatus: 'closed' }],
        future: { value: 2 },
      }
      const model = insertAfter(
        insertAfter(insertAfter(EMPTY_MODEL, 'start', tail), 'start', {
          ...item,
          ...extra,
        } as typeof item),
        'start',
        first
      )
      const old = structuredClone(model)
      expect([...moveTargets(model, item.id).keys()]).toEqual(['start', tail.id])
      const last = move(model, item.id, tail.id)
      expect(model).toEqual(old)
      expect(last.root.next?.next?.id).toBe(tail.id)
      expect(last.root.next?.next?.next).toEqual({
        ...item,
        ...extra,
        next: null,
      })
      expect(move(last, item.id, first.id)).toEqual(model)
      expect(moveCard(model, item.id, item.id)).toEqual({ reason: 'same' })
      expect(moveCard(model, item.id, first.id)).toEqual({ reason: 'same' })
      expect(moveCard(model, item.id, 'absent')).toEqual({ reason: 'outside' })
    }
  )

  it('rejects unsafe return edges in either direction and fixed endpoints', () => {
    const { model } = sample('safety', (k) => k, '')
    expect(moveTargets(model, 'review').size).toBe(0)
    expect(moveTargets(model, 'fix').size).toBe(0)
    expect(moveTargets(model, 'start').size).toBe(0)
    expect(moveCard(model, 'review', 'start')).toEqual({ reason: 'return' })
    expect(moveCard(model, 'fix', 'review')).toEqual({ reason: 'return' })
    expect(moveCard(model, 'start', 'review')).toEqual({ reason: 'fixed' })
  })

  it('keeps nested subtrees intact, prevents cross-group reordering and crossing a join', () => {
    const { model } = sample('purchase', (k) => k, '')
    const inner = blankNode('condition') as ConditionNode
    const nested = addBranch(addBranch(insertBranchHead(model, 'budget', 'high', inner), 'budget'), 'budget')
    const group = nested.root.next as ConditionNode
    const third = group.branches[2]
    const leaf = blankNode('data')
    const tree = insertBranchHead(nested, inner.id, inner.branches[0].id, leaf)
    const nestedTarget = `${inner.id}:${inner.branches[1].id}`
    expect([...moveTargets(tree, leaf.id).keys()]).toEqual([nestedTarget])
    expect(moveTargets(tree, 'director').has(nestedTarget)).toBe(false)
    const relocated = move(tree, leaf.id, nestedTarget)
    const movedInner = findNode(relocated, inner.id) as ConditionNode
    expect(movedInner.branches[0].child).toBeNull()
    expect(movedInner.branches[1].child).toEqual(leaf)
    expect(movedInner.next?.id).toBe('director')
    const before = structuredClone(tree)
    const moved = move(tree, 'budget:high', `budget:${third.id}`)
    const after = moved.root.next as ConditionNode
    expect(after.branches[2]).toEqual((tree.root.next as ConditionNode).branches[0])
    expect(after.branches.at(-1)?.id).toBe('low')
    expect(after.next).toEqual(group.next)
    expect(moveCard(tree, 'budget:low', 'budget:high')).toEqual({
      reason: 'fixed',
    })
    expect(moveCard(tree, 'budget:high', 'budget:low')).toEqual({
      reason: 'fixed',
    })
    expect(moveCard(tree, 'budget:high', `${inner.id}:${inner.branches[0].id}`)).toEqual({ reason: 'group' })
    expect(moveCard(tree, leaf.id, 'budget:low')).toEqual({ reason: 'layer' })
    expect(moveCard(tree, 'director', 'budget')).toEqual({ reason: 'layer' })
    expect(moveCard(tree, inner.id, 'director')).toEqual({ reason: 'fixed' })
    const across = move(tree, 'director', 'budget:low')
    expect(findNode(across, inner.id)?.next).toBeNull()
    expect(findNode(across, 'director')?.next?.id).toBe('manager')
    expect((across.root.next as ConditionNode).next).toEqual(group.next)
    expect(tree).toEqual(before)
  })
})
