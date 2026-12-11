import { describe, expect, it } from "vitest"

import { clampZoom, downloadLinkProps, fileNameOf, fitZoom, stepZoom, wrapIndex } from "./image-preview-state"

describe("看图浮层 · 缩放", () => {
  it("按档位放大缩小，不在档位上时往对的方向走", () => {
    expect(stepZoom(1, 1)).toBe(1.25)
    expect(stepZoom(1, -1)).toBe(0.75)
    // 适应窗口算出 0.63：放大到 0.75、缩小到 0.5，不会「点放大反而变小」
    expect(stepZoom(0.63, 1)).toBe(0.75)
    expect(stepZoom(0.63, -1)).toBe(0.5)
    expect(stepZoom(8, 1)).toBe(8)
    expect(stepZoom(0.1, -1)).toBe(0.1)
  })

  it("滚轮缩放夹在上下限里", () => {
    expect(clampZoom(20)).toBe(8)
    expect(clampZoom(0.01)).toBe(0.1)
  })

  it("适应窗口：大图缩进去，小图不放大，转 90° 按宽高对调算", () => {
    expect(fitZoom({ w: 4000, h: 1000 }, { w: 1000, h: 800 }, 0)).toBe(0.25)
    expect(fitZoom({ w: 300, h: 200 }, { w: 1000, h: 800 }, 0)).toBe(1)
    expect(fitZoom({ w: 4000, h: 1000 }, { w: 1000, h: 800 }, 90)).toBe(0.2)
    expect(fitZoom({ w: 4000, h: 1000 }, { w: 1000, h: 800 }, -270)).toBe(0.2)
    expect(fitZoom({ w: 0, h: 0 }, { w: 1000, h: 800 }, 0)).toBe(1)
  })
})

describe("看图浮层 · 翻页与下载名", () => {
  it("首尾相接", () => {
    expect(wrapIndex(3, 3)).toBe(0)
    expect(wrapIndex(-1, 3)).toBe(2)
    expect(wrapIndex(0, 0)).toBe(0)
  })

  it("文件名取地址最后一段", () => {
    expect(fileNameOf("/uploads/2026/12/09/branch_68f8.png")).toBe("branch_68f8.png")
    expect(fileNameOf("/uploads/a/%E5%9B%BE.png?x=1")).toBe("图.png")
    expect(fileNameOf("/uploads/")).toBe("image")
  })
})

describe("看图浮层 · 下载按钮", () => {
  const origin = "https://admin.example.com"

  it("同源的图（相对地址 / 本站绝对地址 / blob / data）走 download", () => {
    for (const src of ["/uploads/2026/12/a.png", "uploads/a.png", `${origin}/uploads/a.png`, "blob:https://admin.example.com/1", "data:image/png;base64,AAAA"]) {
      expect(downloadLinkProps(src, origin), src).toEqual({ download: fileNameOf(src) })
    }
    expect(downloadLinkProps("/uploads/a.png", origin, "发票.png")).toEqual({ download: "发票.png" })
  })

  it("跨源的图不给 download：浏览器会忽略它、把整个应用标签页导航走 —— 改成新标签页打开", () => {
    for (const src of ["https://cdn.other.com/a.png", "//cdn.other.com/a.png", "http://admin.example.com/a.png"]) {
      expect(downloadLinkProps(src, origin), src).toEqual({ target: "_blank", rel: "noopener noreferrer" })
    }
  })
})
