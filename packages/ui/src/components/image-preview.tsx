import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import {
  IconArrowsMaximize,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconRotateClockwise,
  IconX,
  IconZoomIn,
  IconZoomOut,
} from "@tabler/icons-react"

import { useT } from "@admin/ui/lib/i18n"
import { cn } from "@admin/ui/lib/utils"

import { clampZoom, downloadLinkProps, fileNameOf, fitZoom, stepZoom, wrapIndex, type Size } from "./image-preview-state"

export type PreviewImage = {
  src: string
  /** 图片说明，显示在左上角；也用作读屏文字 */
  alt?: string
  /** 下载时的文件名，不给就取地址最后一段 */
  name?: string
}

/**
 * 看图浮层（照飞书）：全屏暗底、图居中；底部一条工具栏 —— 上一张 / 下一张 · 缩小 · 比例 · 放大 ·
 * 适应窗口 / 原始大小 · 旋转 · 下载；右上角关闭。
 *
 * 和 `file-viewer` 是两件事：那个是按文件取**字节**渲染 PDF / Office 的；这个只看**能直接 `<img src>` 的图片**
 * （正文里的 `/uploads/...`），不取字节、不带第三方 renderer，体积几乎为零。
 *
 * 用法：调用方持有 `index`（`null` = 关着），点哪张图就设成哪张的下标。
 *
 * 键盘：← / → 翻页 · + / − 缩放 · 0 适应窗口 · 1 原始大小 · R 旋转 · Esc 关闭。
 * 滚轮缩放；放大后按住拖动。
 */
export function ImagePreview({
  images,
  index,
  onIndexChange,
  onClose,
}: {
  images: PreviewImage[]
  index: number | null
  onIndexChange: (i: number) => void
  onClose: () => void
}) {
  const t = useT()
  const open = index != null && images.length > 0
  const i = open ? wrapIndex(index, images.length) : 0
  const img = images[i]

  // 比例：'fit' 跟着窗口和旋转走；数字是人点过放大 / 缩小之后定下来的
  const [zoom, setZoom] = React.useState<number | "fit">("fit")
  const [rotation, setRotation] = React.useState(0)
  const [offset, setOffset] = React.useState({ x: 0, y: 0 })
  const [natural, setNatural] = React.useState<Size>({ w: 0, h: 0 })
  const [box, setBox] = React.useState<Size>({ w: 0, h: 0 })
  const [failed, setFailed] = React.useState(false)

  // 换一张就回到适应窗口
  React.useEffect(() => {
    setZoom("fit")
    setRotation(0)
    setOffset({ x: 0, y: 0 })
    setNatural({ w: 0, h: 0 })
    setFailed(false)
  }, [img?.src])

  // 可视区尺寸：舞台是浮层里的一个固定盒子，ResizeObserver 跟着窗口变
  const ro = React.useRef<ResizeObserver | null>(null)
  const stageRef = React.useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect()
    if (!el) return
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight })
    measure()
    ro.current = new ResizeObserver(measure)
    ro.current.observe(el)
  }, [])

  const fit = fitZoom(natural, { w: box.w - 48, h: box.h - 48 }, rotation)
  const scale = zoom === "fit" ? fit : zoom
  const setScale = (z: number) => {
    setZoom(clampZoom(z))
    if (z <= fit) setOffset({ x: 0, y: 0 })
  }
  const fitWindow = () => {
    setZoom("fit")
    setOffset({ x: 0, y: 0 })
  }
  const go = (d: 1 | -1) => images.length > 1 && onIndexChange(wrapIndex(i + d, images.length))

  const onKeyDown = (e: React.KeyboardEvent) => {
    const k = e.key
    if (k === "ArrowLeft") go(-1)
    else if (k === "ArrowRight") go(1)
    else if (k === "+" || k === "=") setScale(stepZoom(scale, 1))
    else if (k === "-" || k === "_") setScale(stepZoom(scale, -1))
    else if (k === "0") fitWindow()
    else if (k === "1") setScale(1)
    else if (k === "r" || k === "R") setRotation((r) => r + 90)
    else return
    e.preventDefault()
  }

  // 拖动：只在按住时跟踪，松手就停
  const drag = React.useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  // 这次按下之后挪过没有：挪过就是拖动，松手时那一下 click 不当成「点空白处关掉」
  const dragged = React.useRef(false)
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    drag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
    dragged.current = false
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) dragged.current = true
    setOffset({ x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y })
  }
  const onPointerUp = () => {
    drag.current = null
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/85 duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
        <DialogPrimitive.Popup
          data-slot="image-preview"
          aria-label={img?.alt || t("图片预览")}
          onKeyDown={onKeyDown}
          className="fixed inset-0 z-50 flex flex-col text-white outline-none"
        >
          <div className="flex h-12 shrink-0 items-center gap-3 px-4">
            <span className="min-w-0 flex-1 truncate text-sm text-white/80">{img?.alt || (img ? img.name ?? fileNameOf(img.src) : "")}</span>
            <DialogPrimitive.Close
              aria-label={t("关闭")}
              className="flex size-9 items-center justify-center rounded-full bg-white/10 hover:bg-white/20"
            >
              <IconX className="size-5" />
            </DialogPrimitive.Close>
          </div>

          <div
            ref={stageRef}
            className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing"
            onWheel={(e) => setScale(scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1))}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            // 点在图外面的空白处关掉（拖过就不算点）
            onClick={(e) => e.target === e.currentTarget && !dragged.current && onClose()}
          >
            {img && !failed && (
              <img
                key={img.src}
                src={img.src}
                alt={img.alt ?? ""}
                draggable={false}
                onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                onError={() => setFailed(true)}
                className="pointer-events-none absolute top-1/2 left-1/2 max-w-none transition-transform duration-100"
                style={{
                  width: natural.w || undefined,
                  height: natural.h || undefined,
                  transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) rotate(${rotation}deg) scale(${scale})`,
                  visibility: natural.w ? "visible" : "hidden",
                }}
              />
            )}
            {failed && <p className="absolute inset-0 flex items-center justify-center text-sm text-white/70">{t("图片加载失败")}</p>}

            {images.length > 1 && (
              <>
                <SideButton side="left" label={t("上一张")} onClick={() => go(-1)} />
                <SideButton side="right" label={t("下一张")} onClick={() => go(1)} />
              </>
            )}
          </div>

          <div className="flex shrink-0 justify-center pt-2 pb-5">
            <div className="flex items-center gap-1 rounded-lg bg-neutral-900/90 px-2 py-1.5 shadow-lg ring-1 ring-white/10">
              {images.length > 1 && (
                <>
                  <ToolButton label={t("上一张")} onClick={() => go(-1)}>
                    <IconChevronLeft />
                  </ToolButton>
                  <span className="min-w-12 text-center text-sm tabular-nums">
                    {i + 1}/{images.length}
                  </span>
                  <ToolButton label={t("下一张")} onClick={() => go(1)}>
                    <IconChevronRight />
                  </ToolButton>
                  <Divider />
                </>
              )}
              <ToolButton label={t("缩小")} onClick={() => setScale(stepZoom(scale, -1))}>
                <IconZoomOut />
              </ToolButton>
              <span className="min-w-14 text-center text-sm tabular-nums" data-testid="image-preview-zoom">
                {Math.round(scale * 100)}%
              </span>
              <ToolButton label={t("放大")} onClick={() => setScale(stepZoom(scale, 1))}>
                <IconZoomIn />
              </ToolButton>
              <ToolButton
                label={zoom === "fit" ? t("原始大小") : t("适应窗口")}
                onClick={() => (zoom === "fit" ? setScale(1) : fitWindow())}
              >
                {zoom === "fit" ? <span className="text-xs font-semibold">1:1</span> : <IconArrowsMaximize />}
              </ToolButton>
              <Divider />
              <ToolButton label={t("旋转")} onClick={() => setRotation((r) => r + 90)}>
                <IconRotateClockwise />
              </ToolButton>
              {img && (
                <a
                  href={img.src}
                  // 跨源的图 download 不生效、会把应用标签页导航走：那种改成新标签页打开（见 downloadLinkProps）
                  {...downloadLinkProps(img.src, window.location.origin, img.name)}
                  aria-label={t("下载")}
                  title={t("下载")}
                  className="flex size-8 items-center justify-center rounded-md hover:bg-white/15 [&_svg]:size-[18px]"
                >
                  <IconDownload />
                </a>
              )}
            </div>
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function ToolButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex size-8 items-center justify-center rounded-md hover:bg-white/15 [&_svg]:size-[18px]"
    >
      {children}
    </button>
  )
}

function Divider() {
  return <span className="mx-1 h-5 w-px bg-white/20" />
}

function SideButton({ side, label, onClick }: { side: "left" | "right"; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className={cn(
        "absolute top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 [&_svg]:size-6",
        side === "left" ? "left-4" : "right-4"
      )}
    >
      {side === "left" ? <IconChevronLeft /> : <IconChevronRight />}
    </button>
  )
}
