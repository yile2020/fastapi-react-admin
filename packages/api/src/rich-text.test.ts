import { describe, expect, it } from 'vitest'

import { parseRichText, resolveImageSrc, safeLinkHref } from './rich-text'

describe('富文本正文', () => {
  it('脚本不进输出，样式落到文字上', () => {
    const blocks = parseRichText('<p>今晚 <strong>停机</strong></p><script>alert(1)</script>')
    expect(JSON.stringify(blocks)).not.toContain('alert')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ kind: 'paragraph', runs: [{ text: '今晚 ' }, { text: '停机', bold: true }] })
  })

  it('危险的链接和外站图片不放行', () => {
    expect(safeLinkHref('javascript:alert(1)')).toBeFalsy()
    expect(safeLinkHref('https://example.com/a')).toBe('https://example.com/a')
    expect(resolveImageSrc('https://evil.example/a.png', 'https://api.example.com')).toBeFalsy()
    expect(resolveImageSrc('/uploads/a.png', 'https://api.example.com')).toBe('https://api.example.com/uploads/a.png')
  })

  // H5 同源部署时没有接口地址
  it('没有接口地址时，本站的相对图片照常能显示', () => {
    expect(resolveImageSrc('/uploads/a.png', '')).toBe('/uploads/a.png')
  })
})
