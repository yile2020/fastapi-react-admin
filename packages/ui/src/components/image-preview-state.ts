/**
 * 看图浮层（`image-preview.tsx`）的纯计算：缩放档位、适应窗口、翻页。
 * 拆出来是为了能单测 —— 这个包不做组件渲染测试（见 vitest.config.ts）。
 */

/** 放大 / 缩小按钮走的档位（比例） */
export const ZOOM_STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8] as const
export const MIN_ZOOM = ZOOM_STEPS[0]
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1]

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))

/**
 * 从当前比例走到下一档。当前比例不在档位上（滚轮缩放、适应窗口算出来的 0.63）时，
 * 放大取比它大的第一档、缩小取比它小的第一档 —— 不会出现「点放大反而变小」。
 */
export function stepZoom(current: number, dir: 1 | -1): number {
  const eps = 1e-6
  if (dir > 0) return ZOOM_STEPS.find((s) => s > current + eps) ?? MAX_ZOOM
  return [...ZOOM_STEPS].reverse().find((s) => s < current - eps) ?? MIN_ZOOM
}

export type Size = { w: number; h: number }

/**
 * 适应窗口的比例：整张图（按旋转后的朝向）放进可视区，**小图不放大**（最大 1）。
 * 横竖转 90° / 270° 时宽高对调再算。
 */
export function fitZoom(natural: Size, box: Size, rotation: number): number {
  if (!natural.w || !natural.h || !box.w || !box.h) return 1
  const turned = Math.abs(rotation % 180) === 90
  const w = turned ? natural.h : natural.w
  const h = turned ? natural.w : natural.h
  return Math.min(1, box.w / w, box.h / h)
}

/** 翻页：首尾相接 */
export function wrapIndex(i: number, n: number): number {
  if (n <= 0) return 0
  return ((i % n) + n) % n
}

/** 下载用的文件名：取地址最后一段（去掉 query），取不到就用兜底名 */
export function fileNameOf(src: string, fallback = "image"): string {
  const last = src.split(/[?#]/)[0].split("/").pop() ?? ""
  try {
    return decodeURIComponent(last) || fallback
  } catch {
    return last || fallback
  }
}

export type DownloadLinkProps = { download: string } | { target: "_blank"; rel: "noopener noreferrer" }

/**
 * 下载按钮那个 `<a>` 的属性。
 *
 * 🔴 `download` 只对同源的地址生效：跨源的 `<a href download>` 浏览器忽略 `download`、当普通链接跟过去，
 * 整个应用标签页被导航到图片地址上（多页签、没保存的表单一起没了）。跨源的改成新标签页打开，让人自己另存。
 * `blob:` / `data:` 的 download 照样生效。`origin` 由调用方传（`window.location.origin`），这里保持纯函数好测。
 */
export function downloadLinkProps(src: string, origin: string, name?: string): DownloadLinkProps {
  let url: URL
  try {
    url = new URL(src, origin)
  } catch {
    return { target: "_blank", rel: "noopener noreferrer" }
  }
  const sameOrigin = url.protocol === "blob:" || url.protocol === "data:" || url.origin === origin
  return sameOrigin ? { download: name ?? fileNameOf(src) } : { target: "_blank", rel: "noopener noreferrer" }
}
