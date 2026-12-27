import { useDidHide } from '@tarojs/taro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import {
  createSerialQueue,
  draftSnapshot,
  type FormData,
  type FormSchema,
  persistDraft,
  type ProgressForecastStep,
} from '@admin/api'
import { t } from '@admin/i18n'

import { api } from '@/lib/api'
import { toast } from '@/lib/nav'
import { ALL } from '@/lib/workflow'

/** 发起审批。响应类型手写的原因同 `lib/workflow.ts` */
export type Definition = { id: string; code: string; name: string; category: string | null; description: string | null; sort: number }

export type StartForm = {
  definition: Definition
  form: FormSchema
  /** 只用到开始节点上的发起人字段权限（没配 = 可填） */
  model: { root: { fieldPerms?: Record<string, string> } }
  select_nodes: { id: string; name: string }[]
}

export type Draft = { form: FormData; ai_filled: string[]; updated_time: string }

const DRAFTS = [...ALL, 'drafts']

/** 我能发起的流程（已发布、发起范围里有我） */
export const useStartable = () =>
  useQuery({
    queryKey: [...ALL, 'startable'],
    queryFn: async () => (await api.GET('/api/v1/sys/workflow/startable')) as Definition[],
  })

export const useDrafts = () =>
  useQuery({
    queryKey: DRAFTS,
    queryFn: async () => (await api.GET('/api/v1/sys/workflow/drafts')) as { code: string }[],
  })

export const useStartForm = (code: string) =>
  useQuery({
    queryKey: [...ALL, 'start-form', code],
    // 填到一半不能换表单：流程改了版本，下次进来再用新的
    staleTime: Infinity,
    gcTime: 0,
    queryFn: async () => (await api.GET('/api/v1/sys/workflow/startable/{code}', { params: { path: { code } } })) as StartForm,
  })

/** 所有草稿的保存共用一条队：一次保存没落地，后一次不发，重新打开时也不读 */
const queue = createSerialQueue()

export const fetchDraft = async (code: string) =>
  (await api.GET('/api/v1/sys/workflow/drafts/{code}', { params: { path: { code } } })) as Draft | null

/** 没有草稿是 `null`。离开页面就扔掉缓存，否则再进来拿到的还是第一次的「没有草稿」 */
export const useDraft = (code: string, enabled: boolean) =>
  useQuery({
    queryKey: [...DRAFTS, code],
    enabled,
    staleTime: Infinity,
    gcTime: 0,
    queryFn: async () => {
      await queue.idle()
      return fetchDraft(code)
    },
  })

export const removeDraft = (code: string) => api.DELETE('/api/v1/sys/workflow/drafts/{code}', { params: { path: { code } } })

/** 按当前填的内容试算流程，不写库。留着上一次的结果，改一个字不让整条进度闪一下 */
export const usePreview = (code: string, form: FormData, selected: Record<string, string[]>) =>
  useQuery({
    queryKey: [...ALL, 'preview', code, form, selected],
    staleTime: 10_000,
    placeholderData: (prev) => prev,
    queryFn: async () =>
      (await api.POST('/api/v1/sys/workflow/startable/{code}/preview', {
        params: { path: { code } },
        body: { form, selected },
      })) as { steps: ProgressForecastStep[] },
  })

export function useStartInstance() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: {
      code: string
      form: FormData
      selected: Record<string, string[]>
      key: string
      urgent: boolean
      /** 内容来自旧单：提交后别删这个流程的草稿 */
      keep_draft: boolean
    }) => (await api.POST('/api/v1/sys/workflow/instances', { body })) as { instance_id: string },
    onSuccess: () => qc.invalidateQueries({ queryKey: ALL }),
  })
}

/**
 * 边填边存草稿：停手 1.5 秒存一次，内容没变不存；离开页面、切到后台时把排着的那次补发。
 *
 * 🔴 提交前要 `stop()`：等排着的、路上的全部落地，之后也不再发 —— 否则服务端刚删掉的草稿又被存回来，
 * 下次打开「已恢复你没提交的内容」，而那张单其实已经交了。提交失败用 `resume()` 接着存
 */
export function useDraftAutosave(
  code: string,
  form: FormData,
  marks: string[],
  /** 存之前和服务端对过的 AI 标记，交回去同步本地 */
  onServerMarks: (server: readonly string[] | null) => void,
  enabled: boolean,
  blank: boolean,
) {
  const qc = useQueryClient()
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [savedRaw, setSavedRaw] = useState<string | null>(null)
  const stopped = useRef(false)
  const gone = useRef(false)
  const last = useRef(draftSnapshot(form, marks))
  /** 改过、还没发出去的那次 */
  const waiting = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!enabled) return
    if (draftSnapshot(form, marks) === last.current) {
      waiting.current = null
      return
    }
    const save = () => {
      // 停着时不发但留着：提交失败之后离开页面还要补
      if (stopped.current) return
      waiting.current = null
      void queue.run(async () => {
        if (stopped.current || draftSnapshot(form, marks) === last.current) return
        setStatus('saving')
        try {
          const saved = await persistDraft(form, marks, blank, {
            fetchMarks: async () => {
              const d = await fetchDraft(code)
              return d && (d.ai_filled ?? [])
            },
            save: (f, ai) =>
              api.PUT('/api/v1/sys/workflow/drafts/{code}', { params: { path: { code } }, body: { form: f, ai_filled: ai } }),
            remove: () => removeDraft(code),
          })
          last.current = draftSnapshot(form, saved.marks)
          if (saved.server !== undefined) onServerMarks(saved.server)
          setSavedRaw(last.current)
          setStatus('saved')
          void qc.invalidateQueries({ queryKey: DRAFTS, exact: true })
        } catch {
          setStatus('error')
          // 页面已经关了，状态那行字画不出来
          if (gone.current) toast(t('关闭前最后填的内容没存上，重新打开补填一下'))
        }
      })
    }
    waiting.current = save
    const timer = setTimeout(save, 1500)
    return () => clearTimeout(timer)
  }, [code, form, marks, onServerMarks, enabled, blank, qc])

  useDidHide(() => waiting.current?.())
  useEffect(
    () => () => {
      gone.current = true
      waiting.current?.()
    },
    [],
  )

  return {
    status: status === 'saved' && savedRaw !== draftSnapshot(form, marks) ? 'idle' : status,
    stop: () => {
      stopped.current = true
      return queue.idle()
    },
    resume: () => {
      stopped.current = false
    },
  }
}

export type Uploaded = { id: string; name: string; size: number }

/** 走审批自己的上传接口（只要登录），`/sys/files/upload` 要权限码，普通员工传不了 */
export const WORKFLOW_UPLOAD = '/api/v1/sys/workflow/files'
