import { Image, Text, View } from '@tarojs/components'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { type Block, type Inline, parseRichText, resolveImageSrc, safeLinkHref } from '@admin/api'

import { API_BASE } from '@/lib/api'
import { openLink, previewImage } from '@/platform/link'

import { Icon } from './ui'


/**
 * 正文 HTML → 自己画。不用 `RichText` 组件：它在 H5 上就是 `innerHTML`，正文里的脚本会执行；
 * 解析器（`@admin/api`）只输出白名单里的东西，两端都安全
 */
export function RichText({ html }: { html: string }) {
  const { t } = useTranslation()
  const blocks = useMemo(() => parseRichText(html), [html])
  if (!blocks.length) return <Text className='muted'>{t('暂无内容')}</Text>
  return <Blocks blocks={blocks} />
}

const Blocks = ({ blocks }: { blocks: Block[] }) => (
  <View className='rt'>
    {blocks.map((b, i) => (
      <BlockView key={i} block={b} />
    ))}
  </View>
)

function BlockView({ block: b }: { block: Block }) {
  switch (b.kind) {
    case 'paragraph':
    case 'heading':
      return (
        <View className={b.kind === 'heading' ? `rt-h${b.level}` : 'rt-p'} style={b.align ? { textAlign: b.align } : undefined}>
          {b.runs.map((r, i) => (
            <Run key={i} run={r} />
          ))}
        </View>
      )
    case 'list':
      return (
        <View className='rt-list'>
          {b.items.map((item, i) => (
            <View key={i} className='rt-item'>
              <Text className='rt-mark'>{b.ordered ? `${b.start + i}.` : '•'}</Text>
              <Blocks blocks={item} />
            </View>
          ))}
        </View>
      )
    case 'quote':
      return (
        <View className='rt-quote'>
          <Blocks blocks={b.children} />
        </View>
      )
    case 'code':
      return <View className='rt-code mono'>{b.text}</View>
    case 'rule':
      return <View className='rt-rule' />
    case 'image':
      return <Picture src={b.src} alt={b.alt} />
  }
}

function Run({ run: r }: { run: Inline }) {
  const href = safeLinkHref(r.href)
  const cls = [
    r.bold && 'rt-b',
    r.italic && 'rt-i',
    r.code && 'rt-c mono',
    href ? 'rt-a' : r.underline && r.strike ? 'rt-us' : r.underline ? 'rt-u' : r.strike && 'rt-s',
  ]
  return (
    <Text userSelect className={cls.filter(Boolean).join(' ')} onClick={href ? () => openLink(href) : undefined}>
      {r.text}
    </Text>
  )
}

/** 只放本服务器的图，外站的不加载（会把读者的 IP 带出去） */
function Picture({ src, alt }: { src: string; alt: string }) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)
  const url = resolveImageSrc(src, API_BASE)
  if (!url || failed) {
    return (
      <View className='rt-noimg'>
        <Icon name='image-off' />
        <Text>{alt || t('图片无法显示')}</Text>
      </View>
    )
  }
  return <Image className='rt-img' mode='widthFix' src={url} onError={() => setFailed(true)} onClick={() => previewImage(url)} />
}
