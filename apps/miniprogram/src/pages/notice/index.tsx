import { View } from '@tarojs/components'
import { useRouter } from '@tarojs/taro'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@admin/api'
import { formatDateTime } from '@admin/i18n'

import { Attachments } from '@/components/attachments'
import { GroupHeader } from '@/components/grouped'
import { NoticeMeta } from '@/components/notice'
import { RichText } from '@/components/rich-text'
import { Screen } from '@/components/screen'
import { Btn, Empty, ErrorBlock, Skeletons } from '@/components/ui'
import { errorText } from '@/lib/api'
import { toast } from '@/lib/nav'
import { publishedAt, useMarkRead, useNotice, useNoticeFiles } from '@/lib/notices'

import './index.css'

export default function NoticePage() {
  const { t } = useTranslation()
  return (
    <Screen title={t('公告')}>
      <Notice />
    </Screen>
  )
}

function Notice() {
  const { t } = useTranslation()
  const id = useRouter().params.id ?? ''
  const q = useNotice(id)
  const n = q.data
  const files = useNoticeFiles(id, (n?.attachment_count ?? 0) > 0)
  const mark = useMarkRead()
  const { mutate } = mark

  // 打开成功就标已读；必须确认的（`require_ack`）不自动标，等读者点底部的按钮
  const marked = useRef(false)
  useEffect(() => {
    if (!n || n.read || n.require_ack || n.notification_id == null || marked.current) return
    marked.current = true
    mutate(n.notification_id)
  }, [n, mutate])

  if (!n) {
    if (!q.isError) return <Skeletons n={2} />
    // 后端对撤回 / 过期 / 删除一律 404，重试多少次都一样，不给重试按钮
    if (q.error instanceof ApiError && q.error.httpStatus === 404)
      return (
        <Empty
          icon='megaphone-off'
          title={t('这条公告已撤回或已过期')}
          hint={t('发布方已经把它收回，或者它过了有效期，正文和附件都看不到了。')}
        />
      )
    return <ErrorBlock title={t('公告拉取失败')} message={q.error.message} onRetry={() => void q.refetch()} />
  }

  const needsAck = n.require_ack && !n.read && n.notification_id != null
  return (
    <>
      <View className='column body'>
        <View className='notice-head'>
          <View id='notice-title' className='notice-title'>
            {n.title}
          </View>
          <NoticeMeta n={n} />
          <View className='notice-time mono'>{t('发布于 {{at}}', { at: formatDateTime(publishedAt(n)) })}</View>
          {n.updated_time && <View className='notice-time mono'>{t('更新于 {{at}}', { at: formatDateTime(n.updated_time) })}</View>}
          {n.expire_time && <View className='notice-time mono'>{t('{{at}} 过期', { at: formatDateTime(n.expire_time) })}</View>}
        </View>
        <View className='card'>
          <RichText html={n.content} />
        </View>
        {n.attachment_count > 0 && (
          <>
            <GroupHeader>{t('附件（{{n}}）', { n: files.data?.length ?? n.attachment_count })}</GroupHeader>
            {files.data ? (
              <View className='card'>
                <Attachments files={files.data} />
              </View>
            ) : files.isError ? (
              <ErrorBlock title={t('附件加载失败')} message={files.error.message} onRetry={() => void files.refetch()} />
            ) : (
              <Skeletons n={1} />
            )}
          </>
        )}
      </View>
      {needsAck && (
        <View className='bottom-bar'>
          <View className='column bottom-bar-body'>
            <Btn
              id='notice-ack'
              busy={mark.isPending}
              onClick={() =>
                mutate(n.notification_id!, {
                  onSuccess: () => toast(t('已确认阅读')),
                  onError: (e) => toast(`${t('没能标为已读')}：${errorText(e)}`),
                })
              }
            >
              {t('我已阅读')}
            </Btn>
          </View>
        </View>
      )}
    </>
  )
}
