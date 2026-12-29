import { Text, View } from '@tarojs/components'
import { useDidShow, useRouter } from '@tarojs/taro'
import { useCallback, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  ApiError,
  forecastItems,
  type FormData,
  activeFormData,
  initialFormData,
  isBlankDraft,
  formRules,
  keepUntouchedMarks,
  missingRequired,
  pendingMarks,
  restoreMarks,
  syncMarks,
} from '@admin/api'
import { formatDateTime } from '@admin/i18n'

import { GroupHeader, GroupNote } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { Avatar, Btn, ErrorBlock, Icon, Skeletons, Spinner } from '@/components/ui'
import { type Files, PickNodes, Track } from '@/components/workflow'
import { WorkflowForm } from '@/components/workflow-form'
import { errorText } from '@/lib/api'
import { useDebounced } from '@/lib/debounce'
import { replace, toast } from '@/lib/nav'
import { useMe } from '@/lib/session'
import { newKey, useInstance } from '@/lib/workflow'
import {
  type Draft,
  fetchDraft,
  removeDraft,
  type StartForm,
  useDraft,
  useDraftAutosave,
  usePreview,
  useStartForm,
  useStartInstance,
} from '@/lib/workflow-start'

import './index.css'

export default function WorkflowFillPage() {
  const { t } = useTranslation()
  return (
    <Screen title={t('发起审批')}>
      <Loader />
    </Screen>
  )
}

/**
 * `?from=<实例 ID>` 是重新发起：内容从旧单复制，不读也不写这个流程的草稿 —— 那是另一张没写完的单。
 * 草稿存在服务端，一人一流程一份：网页端填了一半，这里能接着填
 */
function Loader() {
  const { t } = useTranslation()
  const { code = '', from = '' } = useRouter().params
  const start = useStartForm(code)
  const old = useInstance(from)
  const draft = useDraft(code, from === '')

  const failed = [start, ...(from ? [old] : [])].find((q) => q.isError && !q.data)
  if (failed) return <ErrorBlock title={t('表单拉取失败')} message={failed.error?.message} onRetry={() => void failed.refetch()} />
  if (!start.data || (from ? !old.data : draft.isPending)) return <Skeletons n={3} />
  return from ? (
    <Filler code={code} start={start.data} initial={old.data!.form_data} files={old.data!.files} fromOld />
  ) : (
    <Filler code={code} start={start.data} initial={draft.data?.form} draft={draft.data} draftFailed={draft.isError} />
  )
}

function Filler({
  code,
  start,
  initial = {},
  files,
  draft: restored,
  draftFailed,
  fromOld = false,
}: {
  code: string
  start: StartForm
  /** 草稿或旧单，只在进来时读一次，之后以手上正在填的为准 */
  initial?: FormData
  files?: Files
  draft?: Draft | null
  draftFailed?: boolean
  fromOld?: boolean
}) {
  const { t } = useTranslation()
  const me = useMe()
  const submitter = useStartInstance()

  // 开始节点上配的发起人字段权限：hidden 的不出现，readonly 的只显示，没配的可填
  const { fields, perms, editable } = useMemo(() => {
    const own = start.model.root.fieldPerms ?? {}
    const shown = start.form.fields.filter((f) => own[f.id] !== 'hidden')
    return {
      fields: shown,
      perms: Object.fromEntries(shown.map((f) => [f.id, own[f.id] ?? 'editable'])),
      editable: new Set(shown.filter((f) => (own[f.id] ?? 'editable') === 'editable').map((f) => f.id)),
    }
  }, [start])

  // 流程可能改过版本，旧内容只取现在还能填的字段
  const [form, setForm] = useState<FormData>(() => initialFormData({ fields }, initial, editable))
  const [marks, setMarksState] = useState(() => restoreMarks(restored?.ai_filled, initial, editable))
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [urgent, setUrgent] = useState(false)
  const [showRestored, setShowRestored] = useState(!!restored && Object.keys(form).length > 0)
  const [uploading, setUploading] = useState(0)
  const [busy, setBusy] = useState(false)
  // 一次填写一个幂等键：重试、双击不会建出两张单
  const [key] = useState(newKey)

  // 附件上传完的旧闭包、回到前台、自动保存都会读写这两样，走 ref 拿最新的
  const formRef = useRef(form)
  const marksRef = useRef(marks)
  const setMarks = useCallback((next: string[]) => {
    marksRef.current = next
    setMarksState(next)
  }, [])
  const applyServerMarks = useCallback(
    (server: readonly string[] | null) => setMarks(syncMarks(marksRef.current, server)),
    [setMarks],
  )
  /** 网页端可能刚把 AI 填的核对完，重拉一次对一下。取不到就不动，不替人当成核对过 */
  const refreshMarks = async () => {
    if (marksRef.current.length === 0) return
    const d = await fetchDraft(code).catch(() => undefined)
    if (d !== undefined) applyServerMarks(d && (d.ai_filled ?? []))
  }
  useDidShow(() => void refreshMarks())

  const draft = useDraftAutosave(code, form, marks, applyServerMarks, !fromOld, isBlankDraft({ fields }, form))

  const active = useMemo(() => activeFormData({ fields }, form, editable), [fields, form, editable])
  const inputs = useMemo(() => ({ form: active, selected }), [active, selected])
  const settled = useDebounced(inputs, 400)
  const preview = usePreview(code, settled.form, settled.selected)
  const steps = preview.data?.steps
  // 自选审批人只问会走到的节点（服务端也只校验这些）；试算没回来时先全列出来
  const pickNodes = steps ? start.select_nodes.filter((n) => steps.some((s) => s.node_id === n.id)) : start.select_nodes

  const inactive = useMemo(() => formRules({ fields }, form).inactive, [fields, form])
  const unchecked = pendingMarks(marks, inactive, editable)

  const dropError = (id: string) => setErrors((old) => Object.fromEntries(Object.entries(old).filter(([k]) => k !== id)))

  const change = (next: FormData, id: string) => {
    // 人改过 AI 填的字段就算核对过了
    setMarks(keepUntouchedMarks(marksRef.current, formRef.current, next))
    formRef.current = next
    setForm(next)
    dropError(id)
  }

  const submit = async () => {
    setBusy(true)
    try {
      if (unchecked.length > 0) await refreshMarks()
      const pending = pendingMarks(marksRef.current, inactive, editable)
      const errs: Record<string, string> = Object.fromEntries([
        ...pending.map((id) => [id, t('AI 填的，还没核对：到网页端点「没问题」，或在这里改过')]),
        ...Object.entries(missingRequired({ fields }, form, editable)).map(([id, f]) => [id, t('请填写「{{f}}」', { f })]),
        ...pickNodes.filter((n) => !selected[n.id]?.length).map((n) => [n.id, t('请选择审批人')]),
      ])
      setErrors(errs)
      if (pending.length > 0) return toast(t('还有 {{n}} 项 AI 填的没核对，请到网页端核对', { n: pending.length }))
      if (Object.keys(errs).length > 0) return toast(t('还有 {{n}} 项没填', { n: Object.keys(errs).length }))

      await draft.stop()
      try {
        const { instance_id } = await submitter.mutateAsync({
          code,
          form: active,
          // 走不到的节点上选过的人不带过去
          selected: Object.fromEntries(pickNodes.map((n) => [n.id, selected[n.id]])),
          key,
          urgent,
          keep_draft: fromOld,
        })
        toast(t('已提交'))
        replace('workflow-detail', { id: instance_id })
      } catch (err) {
        // 后端的字段级错误（字段 ID → 原因）挂到字段下面
        if (err instanceof ApiError && err.detail && typeof err.detail === 'object') setErrors(err.detail as Record<string, string>)
        toast(errorText(err))
        draft.resume()
      }
    } finally {
      setBusy(false)
    }
  }

  const clear = async () => {
    setBusy(true)
    await draft.stop()
    try {
      await removeDraft(code)
      formRef.current = {}
      setForm({})
      setMarks([])
      setErrors({})
      setShowRestored(false)
    } catch (err) {
      toast(errorText(err))
    } finally {
      draft.resume()
      setBusy(false)
    }
  }

  const status = { idle: '', saving: t('草稿保存中…'), saved: t('草稿已保存'), error: t('草稿没存上，再改一下会重试') }[draft.status]

  return (
    <>
      <View className='column body'>
        <View className='fill-head'>
          <Avatar name={start.definition.name} small />
          <View className='item'>
            <View className='item-title strong'>{start.definition.name}</View>
            <View className='row-sub'>{start.definition.description || t('填写后提交，审批流程见下方')}</View>
          </View>
        </View>

        {fromOld ? (
          <View className='banner'>{t('内容复制自原来那张单，改好再提交。')}</View>
        ) : showRestored ? (
          <View id='draft-restored' className='banner'>
            {t('已恢复你 {{at}} 没提交的内容', { at: formatDateTime(restored?.updated_time) })}
            <View id='draft-clear' className='link' hoverClass='pressed' onClick={() => !busy && uploading === 0 && void clear()}>
              {t('清空重填')}
            </View>
          </View>
        ) : draftFailed ? (
          <View className='banner banner-warn'>{t('上次的草稿没读出来，可以照常填写')}</View>
        ) : null}
        {unchecked.length > 0 && (
          <View className='banner banner-warn'>
            {t('有 {{n}} 项是网页端 AI 帮你填的，还没核对。到网页端逐项核对后才能提交（在这里改过的那一项算核对过）', { n: unchecked.length })}
          </View>
        )}

        <GroupHeader>{t('申请内容')}</GroupHeader>
        <WorkflowForm
          fields={fields}
          value={form}
          onChange={change}
          perms={perms}
          errors={errors}
          files={files}
          uploading={uploading > 0}
          onUploading={(d) => setUploading((n) => n + d)}
        />

        <PickNodes
          nodes={pickNodes}
          picks={selected}
          errors={errors}
          onChange={(id, users) => {
            setSelected((old) => ({ ...old, [id]: users }))
            dropError(id)
          }}
        />

        <GroupHeader extra={preview.isFetching && <Spinner />}>{t('审批流程')}</GroupHeader>
        {steps ? (
          <Track
            items={[
              { key: 'start', kind: 'start', title: t('发起申请'), state: 'done', people: [{ name: me?.nickname ?? '' }] },
              ...forecastItems(steps, t, 'starter'),
              { key: 'end', kind: 'end', title: t('结束'), state: 'future' },
            ]}
          />
        ) : preview.isError ? (
          <ErrorBlock title={t('流程试算失败')} message={preview.error.message} onRetry={() => void preview.refetch()} />
        ) : (
          <Skeletons n={1} />
        )}
        <GroupNote>{t('按你当前填写的内容推算，改了条件相关的字段会跟着变')}</GroupNote>
      </View>

      <View className='bottom-bar'>
        <View className='column bottom-bar-body fill-bar'>
          <View className='fill-line'>
            <View id='fill-urgent' className='fill-urgent' onClick={() => setUrgent(!urgent)}>
              <View className={urgent ? 'check-box check-box-on' : 'check-box'}>{urgent && <Icon name='check' />}</View>
              <Text>{t('加急')}</Text>
            </View>
            <Text className={draft.status === 'error' ? 'item-time danger-text' : 'item-time'}>{status}</Text>
          </View>
          <Btn id='fill-submit' busy={busy} disabled={uploading > 0} onClick={() => void submit()}>
            {uploading > 0 ? t('上传中…') : t('提交')}
          </Btn>
        </View>
      </View>
    </>
  )
}
