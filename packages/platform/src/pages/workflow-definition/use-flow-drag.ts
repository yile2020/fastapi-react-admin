import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from '@admin/ui/components/toast'
import type { FlowModel } from '../workflow/api'
import { moveCard, type Drop } from './flow-move'

type Feedback = { id: string; name: string; target?: string; by?: number; text: string; invalid?: boolean }

function scrollSpeed(distance: number, length: number, origin: number) {
  const edge = Math.min(48, length / 5)
  // 在边缘内起拖时，仅向该边缘继续移动才滚动，避免横拖条件时纵向漂移。
  const near = Math.min(edge, origin)
  const far = Math.max(length - edge, origin)
  return Math.round((Math.max(0, distance - far) - Math.max(0, near - distance)) / 3)
}

/** 只接管超过点击阈值的鼠标手势，触屏仍用原生滚动。预览过程不写草稿。 */
export function useFlowDrag(model: FlowModel, commit: (m: FlowModel, id: string) => void) {
  const { t } = useTranslation()
  const [drag, setDrag] = React.useState<Feedback>()
  // Escape releases pointer capture before mouseup. Suppress that gesture's trailing click only.
  const dragged = React.useRef(false)
  const cleanup = React.useRef<(() => void) | null>(null)
  React.useEffect(() => () => cleanup.current?.(), [model])

  function start(e: React.PointerEvent<HTMLDivElement>) {
    dragged.current = false
    const area = e.currentTarget
    const hit = e.target as HTMLElement
    if (e.pointerType !== 'mouse' || e.button !== 0 || !area.contains(hit) || hit.closest('button:not([data-flow-open]), input, [role=menu]')) return
    const card = hit.closest<HTMLElement>('[data-flow-id]')
    const id = card?.dataset.flowId ?? ''
    const name = card?.querySelector('.truncate')?.textContent ?? card?.textContent ?? ''
    const branch = id.includes(':')
    const fixed = card?.dataset.fixed === 'true'
    const original = { x: e.clientX, y: e.clientY, left: area.scrollLeft, top: area.scrollTop }
    let x = original.x
    let y = original.y
    let active = false
    let frame = 0
    let last: string | undefined
    let preview: Drop = { reason: 'outside' }
    const pointer = e.pointerId
    const hint = branch ? t('拖到同组条件卡上调整优先级') : t('拖到连线上的加号插入节点')
    const reason = {
      outside: hint,
      fixed: branch ? t('默认分支固定在最后') : t('起点和终点不可移动'),
      same: t('位置未改变'),
      group: t('只能在同一条件组内排序'),
      layer: t('只能沿当前链或移到同组分支'),
      return: t('移动后退回目标不再是前驱节点'),
    }

    function update() {
      const rect = area.getBoundingClientRect()
      area.parentElement?.style.setProperty('--drag-x', `${Math.min(rect.width - 180, x - rect.left + 14)}px`)
      area.parentElement?.style.setProperty('--drag-y', `${Math.max(0, y - rect.top - 40)}px`)
      const el = document.elementFromPoint(x, y)
      const dest = el && area.contains(el) ? el.closest<HTMLElement>(branch ? '[data-flow-branch]' : '[data-flow-drop]') : null
      const key = (branch ? dest?.dataset.flowBranch : dest?.dataset.flowDrop) ?? ''
      if (last === key) return
      last = key
      preview = fixed ? { reason: 'fixed' } : key ? moveCard(model, id, key) : { reason: 'outside' }
      if ('reason' in preview) {
        setDrag({ id, name, text: reason[preview.reason], invalid: preview.reason !== 'outside' && preview.reason !== 'same' })
      } else {
        const by = preview.by
        const text = by ? (by < 0 ? t('向左移动 {{n}} 位', { n: -by }) : t('向右移动 {{n}} 位', { n: by })) : t('松开插入此处')
        setDrag({ id, name, text, target: key, by })
      }
    }

    function tick() {
      const rect = area.getBoundingClientRect()
      if (!fixed && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) {
        const dx = scrollSpeed(x - rect.left, rect.width, original.x - rect.left)
        const dy = scrollSpeed(y - rect.top, rect.height, original.y - rect.top)
        if (dx || dy) {
          area.scrollBy(dx, dy)
          update()
        }
      }
      frame = requestAnimationFrame(tick)
    }

    function move(event: PointerEvent) {
      if (event.pointerId !== pointer) return
      x = event.clientX
      y = event.clientY
      if (!active) {
        if (Math.hypot(x - original.x, y - original.y) < 5) return
        active = true
        dragged.current = true
        area.setPointerCapture(pointer)
        area.dataset.grabbing = 'true'
        if (id) frame = requestAnimationFrame(tick)
      }
      if (id) update()
      else area.scrollTo(original.left + original.x - x, original.top + original.y - y)
    }

    function stop() {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', keydown, true)
      window.removeEventListener('blur', cancel)
      area.removeEventListener('lostpointercapture', cancel)
      cancelAnimationFrame(frame)
      if (area.hasPointerCapture(pointer)) area.releasePointerCapture(pointer)
      delete area.dataset.grabbing
      cleanup.current = null
      setDrag(undefined)
    }

    function finish(event: PointerEvent) {
      if (event.pointerId !== pointer) return
      if (active && id) {
        x = event.clientX
        y = event.clientY
        update()
        if ('model' in preview) commit(preview.model, id)
        else if (preview.reason !== 'same') toast.info(preview.reason === 'outside' ? t('已取消移动') : reason[preview.reason])
      }
      stop()
    }

    function cancel() {
      if (active && id) toast.info(t('已取消移动'))
      stop()
    }

    function keydown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }
    }

    cleanup.current?.()
    cleanup.current = stop
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('blur', cancel)
    area.addEventListener('lostpointercapture', cancel)
  }
  function guardClick(e: React.MouseEvent) {
    if (!dragged.current || !e.detail) return
    dragged.current = false
    e.preventDefault()
    e.stopPropagation()
  }
  return { drag, start, guardClick }
}
