import { Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow, useRouter } from '@tarojs/taro'
import { createContext, useContext, type PropsWithChildren, type ReactElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { type ActionDraft, beginReassignment, reassignmentExpired, hasWorkflowChanges, lostWorkflowEditRights, retainEditableFields, approvalChanges, activePatch, businessRequest, BUSINESS_TARGET_TEXT, canRunAction, deniedDetail, fieldErrors, isKnownAction, splitActions, uncertain, visibleWorkflowErrors, type BusinessAction, ApiError, editPatch, type FormData, isEmpty, missingRequired, progressItems } from '@admin/api'
import { formatDateTime } from '@admin/i18n'

import { ActionBar, Banner, Button, ConfirmActions, ConfirmSheet, Sheet, Skeleton, StateBlock, Tag, Textarea } from '@/components/mobile'
import { Progress, STATUS_TEXT, STATUS_TONE } from '@/components/mobile-workflow'
import { GroupHeader } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { Chevron, Icon } from '@/components/ui'
import { FormFields, PickNodes, UserPicker } from '@/components/workflow'
import { WorkflowForm, useUploads } from '@/components/workflow-form'
import { RecordField } from '@/components/workflow-form-record'
import { currentPageKey, watchLeave } from '@/platform/leave'
import { errorText } from '@/lib/api'
import { go, goBack, replace, toast } from '@/lib/nav'
import { useMe } from '@/lib/session'
import {
  type ActBody,
  type ActionContext,
  type Action,
  ACTION_TEXT,
  type Capability,
  DONE_TEXT,
  type InstanceDetail,
  todoRun,
  useAct,
  useInstance,
  useMarkInstanceRead,
} from '@/lib/workflow'

import './index.css'

const BackHandler = createContext<((handler: () => void) => void) | null>(null)

export default function WorkflowDetailPage() {
  const back = useRef(goBack)
  const setBack = useCallback((handler: () => void) => { back.current = handler }, [])
  const { id, step } = useRouter().params
  const me = useMe()
  const { t } = useTranslation()
  return (
    <Screen title={t('审批详情')} onBack={() => back.current()}>
      <BackHandler.Provider value={setBack}>
        <Loader key={`${me?.id}:${id}:${step ?? ''}`} />
      </BackHandler.Provider>
    </Screen>
  )
}

function Loader() {
  const { t } = useTranslation()
  const id = useRouter().params.id ?? ''
  const me = useMe()
  const [visible, setVisible] = useState(true)
  useDidHide(() => setVisible(false))
  useDidShow(() => setVisible(true))
  const q = useInstance(id, visible, me ? String(me.id) : '')
  const { mutate: markRead } = useMarkInstanceRead()
  const d = q.data

  // 打开即已读，一次就够
  const marked = useRef(false)
  useEffect(() => {
    if (!d || marked.current) return
    marked.current = true
    if (d.my_task_id) markRead({ id, kind: 'task' })
    if (d.ccs.some((c) => c.user_id === String(me?.id) && !c.read_time)) markRead({ id, kind: 'cc' })
  }, [d, id, me, markRead])

  const [denied, deny] = useState<ApiError | null>(null)
  const problem = denied ?? q.error
  const refresh = async () => (await q.refetch({ throwOnError: true })).data!
  const failure = problem ? (
    <StateBlock kind='error' title={t('审批单打不开')} message={problem.message}
      onRetry={() => void q.refetch().then(r => { if (r.isSuccess) deny(null) })} />
  ) : null
  if (!d || denied || deniedDetail(q.error)) return failure ?? <Skeleton lines={3} />
  return <Detail key={`${me?.id}:${id}`} d={d} visible={visible} verified={q.isEnabled && q.fetchStatus === 'idle' && q.isSuccess}
    retryOnly={q.isEnabled && q.fetchStatus === 'idle' && q.isError && uncertain(q.error)} failure={failure}
    context={{ me: me ? String(me.id) : null, refresh, deny }} />
}

/** 每个动作要填什么，照移动端和网页端 */
type Need = { opinion?: 'optional' | 'required'; users?: 'one' | 'many'; node?: true; task?: true; sign?: true }
const NEED: Record<Action, Need> = {
  approve: { opinion: 'optional' },
  reject: { opinion: 'required' },
  transfer: { users: 'one', opinion: 'optional' },
  cc: { users: 'many' },
  withdraw: { opinion: 'required' },
  terminate: { opinion: 'required' },
  send_back: { node: true, opinion: 'required' },
  reassign: { task: true, users: 'one', opinion: 'optional' },
  add_sign: { sign: true, users: 'many', opinion: 'optional' },
  take_back: {},
  remind: {},
}

const HINT: Partial<Record<Action, string>> = {
  withdraw: '撤回后这张审批单作废，已经审批过的人会收到通知。',
  terminate: '终止后审批立即结束，发起人会收到通知。',
  transfer: '转交后这条待办交给对方处理，你的待办随之结束。',
  cc: '对方会收到通知，并能在「抄送我的」里看到这张单。',
  send_back: '单子回到你选的那一步重新处理，这一步的待办随之结束。退回给发起人时，由发起人改好后重新提交。',
  reassign: '把这条待办交给另一个人处理，不需要原办理人同意。适合办理人离职或长期不在。',
  add_sign: '临时请别人一起审这一步，他们都同意才算数。',
}

const USERS_LABEL: Partial<Record<Action, string>> = { cc: '抄送给', reassign: '改给', add_sign: '请谁一起审', transfer: '转交给' }
const DANGER: Action[] = ['reject', 'terminate', 'withdraw']
/** 办完自己那一步就回列表；撤回、催办这些留在详情里看结果 */
const LEAVE_AFTER: Action[] = ['approve', 'reject', 'transfer', 'send_back', 'add_sign']

function Detail({ d, visible, verified, retryOnly, failure, context }: { retryOnly: boolean; context: ActionContext; d: InstanceDetail; visible: boolean; verified: boolean; failure: ReactElement | null }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState<Action | 'more' | null>(null)
  const me = useMe()
  const i = d.instance

  // 按钮只按服务端给的 `capabilities` 出，不自己从状态推：推出来的规则迟早和服务端对不上
  const custom = !!d.business_actions?.length
  const primary = custom ? [] : (['reject', 'approve'] as const).flatMap((a) => d.capabilities.filter((c) => c.action === a))
  const more = d.capabilities.filter((c) => Object.prototype.hasOwnProperty.call(ACTION_TEXT, c.action) && c.action !== 'approve' && c.action !== 'reject')

  // 被退回到自己手上：改好之后「同意」就是重新提交
  const mine = d.tasks.find((x) => x.id === d.my_task_id)
  const resubmit = mine?.node_id === d.model.root.id && !!mine
  const editable = useMemo(() => new Set(Object.keys(d.field_perms).filter((k) => d.field_perms[k] === 'editable')), [d.field_perms])
  const sentBack = resubmit ? [...d.records].reverse().find((r) => (r.action === 'send_back' || r.action === 'custom') && r.detail?.to === d.model.root.id) : undefined
  const canRestart = i.initiator_id === String(me?.id) && (i.status === 'rejected' || i.status === 'withdrawn')

  // 只存改了的那几个字段，同意时一起交
  const [patch, setPatch] = useState<FormData>({})
  const merged = useMemo(() => ({ ...d.form_data, ...patch }), [d.form_data, patch])
  const nodes = (resubmit && d.select_nodes) || []
  const lastPicks = () => Object.fromEntries((d.select_nodes ?? []).map((n) => [n.id, n.selected]))
  const [picks, setPicks] = useState<Record<string, string[]>>(lastPicks)
  const [generation, setGeneration] = useState(0)
  const uploads = useUploads(generation)
  const { uploading } = uploads
  const act = useAct(d, context)
  const alive = useRef(false)
  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const lock = useRef(false)
  const [selection, select] = useState<{ task: string; id: string; expired?: boolean } | null>(null)
  // 微信的 page-container 会先消费一次返回。等面板卸载并写入视图后再退详情页。
  const { run } = useRouter().params
  const [leaving, setLeaving] = useState<{ task: string | null; waitForSheet: boolean } | null>(null)
  if (leaving && !visible) setLeaving(null)
  useEffect(() => {
    if (!leaving) return
    let cancelled = false
    const page = currentPageKey()
    async function advance(task: string | null) {
      const result = await todoRun.advance(run, context.me, i.id, task).catch(() => ({ kind: 'error' } as const))
      if (cancelled || !alive.current || currentPageKey() !== page || result.kind === 'stopped') return
      if (result.kind === 'next') {
        const { id, run, step } = result
        replace('workflow-detail', { id, run, step })
        return
      }
      if (result.kind === 'done') toast(t('当前待办已全部办完'))
      if (result.kind === 'changed') toast(t('任务已变化，请重新查看。'))
      if (result.kind === 'error') toast(t('无法获取下一张待办，请刷新列表'))
      goBack()
    }
    const timer = setTimeout(() => void advance(leaving.task), leaving.waitForSheet && process.env.TARO_ENV === 'weapp' ? 250 : 0)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [leaving, run, context.me, i.id, t])
  const [ordinary, setOrdinary] = useState<Partial<Record<Action, ActionDraft>>>({})
  const [opinions, setOpinions] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const buttons = d.my_task_id ? d.business_actions ?? [] : []
  const group = splitActions(buttons)
  const unsupported = buttons.some(b => !isKnownAction(b)) ||
    (!!d.my_task_id && !custom && !d.capabilities.some(c => c.action === 'approve'))
  const editableHere = !!d.my_task_id && (custom ? buttons.some(isKnownAction) : !unsupported)
  const showForm = editableHere && editable.size > 0
  const button = selection && !selection.expired && selection.task === d.my_task_id
    ? buttons.find(b => b.id === selection.id && isKnownAction(b)) : undefined
  const opinion = button ? opinions['custom:' + button.id] ?? '' : ''
  const [taskChanged, setTaskChanged] = useState(false)
  const [taskOf, setTaskOf] = useState(d.my_task_id)
  const [previous, setPrevious] = useState(buttons)
  // 任务 ID 可能没变，但重新取详情时字段已只读或办理权限已收回。
  const [rights, setRights] = useState({ editable, editableHere })
  const confirmed = verified ? { editable, editableHere } : null
  const revoked = lostWorkflowEditRights(rights, confirmed)
  if (confirmed && (rights.editable !== editable || rights.editableHere !== editableHere)) setRights(confirmed)
  const lost = previous.some(old => !buttons.some(b => b.id === old.id && isKnownAction(b) === isKnownAction(old)))
  if (taskOf !== d.my_task_id || revoked === 'task' || lost || (selection && !button && !selection.expired)) {
    setTaskChanged(true)
    setTaskOf(d.my_task_id)
    setPrevious(buttons)
    setPatch({})
    setErrors({})
    setOpinions({})
    setOrdinary({})
    setGeneration(generation + 1)
    setPicks(lastPicks())
    if (selection) select({ ...selection, expired: true })
  } else {
    if (revoked === 'fields') {
      // 同一任务只收回部分字段时，意见、选人和其他可编辑字段仍然有效。
      setTaskChanged(true)
      const cancelUpload = uploads.uploadingField && !editable.has(uploads.uploadingField)
      if (cancelUpload) setGeneration(generation + 1)
      uploads.retain(editable, cancelUpload ? generation + 1 : generation)
      setPatch(retainEditableFields(patch, editable))
      setErrors(retainEditableFields(errors, editable))
    }
    if (buttons.length !== previous.length) setPrevious(buttons)
    const retained = Object.entries(ordinary).filter(([a, draft]) =>
      d.capabilities.some(c => c.action === a && c.enabled) &&
      !(a === 'reassign' && verified && reassignmentExpired(draft, d.tasks)),
    )
    if (retained.length !== Object.keys(ordinary).length) {
      setTaskChanged(true)
      setOrdinary(Object.fromEntries(retained))
    }
  }

  // 只接收同一轮可编辑任务的回调。重验期间可以完成上传，换任务或丢失按钮则丢弃。
  const sheetOpen = !!(open || selection)
  const latest = useRef({ d, generation, merged, showForm, sheetOpen, visible })
  useLayoutEffect(() => { latest.current = { d, generation, merged, showForm, sheetOpen, visible } })
  function leave(task: string | null) {
    if (!latest.current.visible) return // 刷新期间已打开其他页面，不能把它退掉。
    // 详情先于待办列表刷新时，用户可能已经关掉「操作不可用」面板。
    // 此时不会再触发关闭的 effect，不能把返回动作留到下次开关面板。
    setLeaving({ task, waitForSheet: latest.current.sheetOpen })
  }
  function change(v: FormData, id: string) {
    const now = latest.current.d
    if (!alive.current || generation !== latest.current.generation || now.field_perms[id] !== 'editable') return
    setPatch(p => editPatch(p, id, v[id], now.form_data))
    setErrors(old => {
      const next = { ...old }
      delete next[id]
      return next
    })
  }

  function report(fields: Record<string, string>) {
    if (!alive.current || generation !== latest.current.generation) return
    select(null)
    setOpen(null)
    const now = latest.current
    const { errors, first, hasHidden } = visibleWorkflowErrors(now.showForm ? now.d : null, now.merged, fields)
    setErrors(errors)
    if (hasHidden) toast(t('有未显示的表单项校验失败，请刷新后重试。'))
    if (first) Taro.nextTick(() => void Taro.pageScrollTo({ selector: '#field-' + first.id, duration: 200, offsetTop: -96 }))
  }

  function openAction(action: Action) {
    if (action === 'reassign') {
      setOrdinary(prev => ({ ...prev, reassign: beginReassignment(prev.reassign, d.tasks) }))
    }
    setOpen(action)
  }

  function choose(b: BusinessAction) {
    if (act.isPending || !verified || !d.my_task_id || !isKnownAction(b) || (b.validate && uploading > 0)) return
    setOpen(null)
    if (b.validate) {
      const form = activePatch(d, patch)
      const missing = missingRequired(d.form_schema, { ...d.form_data, ...form }, editable)
      if (Object.keys(missing).length) {
        report(Object.fromEntries(Object.entries(missing).map(([id, f]) => [id, t('请填写「{{f}}」', { f })])))
        return
      }
    }
    setMessage('')
    // 成功后到面板卸载之间仍可能收到第二次点击。打开新面板时才允许下一次提交。
    lock.current = false
    select({ id: b.id, task: d.my_task_id })
  }

  // 重验失败不能拿旧权限发新请求。唯一例外是原样重放结果不明的业务操作。
  const retry = retryOnly && act.isError && uncertain(act.error) && selection &&
    businessRequest(d, selection.task, selection.id, opinion, patch)
  const sameRequest = retry && retry.ok && JSON.stringify(retry.body) === JSON.stringify(act.variables)
  const ready = (verified || sameRequest) && !!button && !(button.validate && uploading > 0) &&
    (button.opinion !== 'required' || !!opinion.trim())
  async function submitBusiness() {
    if (!selection || !ready || lock.current) return
    const result = businessRequest(d, selection.task, selection.id, opinion, patch)
    if (!result.ok) {
      if (result.reason === 'missing') return report(result.missing)
      return setMessage(result.reason === 'gone' ? t('操作不可用') : t('请填写意见'))
    }
    lock.current = true
    setMessage('')
    try {
      await act.mutateAsync(result.body)
      if (!alive.current) return
      leave(selection.task)
      select(null)
      toast(t('操作成功'))
    } catch (error) {
      lock.current = false
      if (!alive.current) return
      if (generation !== latest.current.generation && uncertain(error)) return
      const fields = generation === latest.current.generation && fieldErrors(error)
      if (fields) return report(fields)
      setMessage(uncertain(error) ? t('未收到办理结果，可重试。') : error instanceof Error ? error.message : t('操作不可用'))
    }
  }
  const reason = !button && selection ? (message && !uncertain(act.error) ? message : t('任务已变化，请重新查看。')) : message
  const danger = button && (button.style === 'danger' || button.target === 'cancel' || button.target === 'reject')

  /** 同意（和「在我之后」加签）要一起交的内容；还有没填的就抛出要说的话 */
  const formBody = (action: Action): Partial<ActBody> => {
    const { missing, changes } = approvalChanges(d.form_schema, merged, patch, editable)
    if (missing.length > 0) throw new Error(t('请先填写：{{f}}', { f: missing.join('、') }))
    const body: Partial<ActBody> = Object.keys(changes).length > 0 ? { form: changes } : {}
    if (action !== 'approve' || nodes.length === 0) return body
    const empty = nodes.filter((n) => !picks[n.id]?.length)
    if (empty.length > 0) throw new Error(t('请选择审批人：{{n}}', { n: empty.map((n) => n.name).join('、') }))
    return { ...body, selected: picks }
  }

  const dirty = !leaving && hasWorkflowChanges(patch, uploads.uploadingHere, opinions, ordinary, picks, lastPicks())
  if (leaving) return <Skeleton lines={3} />

  // 标题多半就是「谁的什么申请」，标题里有的不再说一遍
  const who = [i.initiator_name, i.definition_name].filter((x) => x && !i.title.includes(x)).join(' · ')
  const hasFields = d.form_schema.fields.some((f) => f.type !== 'description' && d.field_perms[f.id] !== 'hidden' && !isEmpty(d.form_data[f.id]))

  return (
    <>
      {failure ?? <>
      <View className='column body'>
        <View className='card'>
          <View id='wf-title' className='wf-title'>
            {i.title}
          </View>
          {/* 审批走到哪和业务办到哪是两件事：徽标只说审批，业务状态自带名字跟在后面 */}
          <View className='wf-status'>
            <Tag tone={STATUS_TONE[i.status]}>{t(STATUS_TEXT[i.status])}</Tag>
            {d.business_status && (
              <Text className='wf-business'>
                <Text className='muted'>{t('业务状态')} </Text>
                {d.business_status}
              </Text>
            )}
          </View>
          {/* 摘要是申请内容前三项拼的，下面就有原文；只有一个字段都看不到时才画 */}
          {i.summary && !hasFields && <View className='item-body'>{i.summary}</View>}
          {who && <View className='wf-meta'>{who}</View>}
          <View className='wf-meta'>
            {t('提交于 {{at}}', { at: formatDateTime(i.created_time) })} · {t('编号')} {i.seq}
          </View>
          {i.finished_time && (
            <View className='wf-meta'>
              {t('结束时间')} {formatDateTime(i.finished_time)}
            </View>
          )}
        </View>

        {taskChanged && <Banner className='wf-gap' tone='warning'>{t('任务已变化，请重新查看。')}</Banner>}
        {unsupported && <Banner className='wf-gap'>{t('请更新客户端或在网页端办理。')}</Banner>}
        {resubmit ? (
          <Banner id='wf-sent-back' className='wf-gap' tone='warning' title={t('{{n}} 退回了你的申请', { n: sentBack?.actor_name ?? '' })}>
            {sentBack?.opinion && <View>{sentBack.opinion}</View>}
            <View>{t('改好之后点「重新提交」，审批从头开始')}</View>
          </Banner>
        ) : !custom && editable.size > 0 ? (
          <Banner className='wf-gap'>{t('带输入框的字段由你在这一步填写，同意时一起提交')}</Banner>
        ) : null}

        <GroupHeader>{t('申请内容')}</GroupHeader>
        {!verified ? <Skeleton lines={1} /> : showForm ? (
          <WorkflowForm
            fields={d.form_schema.fields}
            value={merged}
            perms={d.field_perms}
            files={d.files}
            // 🔴 只记真改过的（#403）：把可填的全带上，会签时会把别人刚改的值盖回去
            onChange={change}
            errors={errors}
            uploads={uploads}
          />
        ) : (
          <FormFields
            RecordField={RecordField}
            fields={d.form_schema.fields.filter((f) => d.field_perms[f.id] !== 'hidden')}
            data={d.form_data}
            files={d.files}
          />
        )}

        <PickNodes nodes={nodes} picks={picks} onChange={(id, users) => setPicks((old) => ({ ...old, [id]: users }))} />

        <GroupHeader>{t('审批进度')}</GroupHeader>
        <Progress items={progressItems(d, t, { audience: resubmit ? 'starter' : 'viewer', formatTime: formatDateTime })} />
      </View>

      {(primary.length > 0 || more.length > 0 || canRestart || !!group.primary) && (
        <ActionBar more={more.length > 0 || group.more.length > 0 ? () => setOpen('more') : undefined}>
          {group.primary && (
            <Button id={`wf-custom-${group.primary.id}`} variant={group.primary.style === 'danger' || group.primary.target === 'cancel' || group.primary.target === 'reject' ? 'reject' : 'primary'}
              disabled={!verified || !isKnownAction(group.primary) || (group.primary.validate && uploading > 0)}
              onClick={() => choose(group.primary)}>
              {group.primary.name}
            </Button>
          )}
          {primary.map((c) => (
            <Button
              key={c.action}
              id={`wf-${c.action}`}
              variant={c.action === 'approve' ? 'primary' : 'reject'}
              disabled={!verified || !c.enabled || (c.action === 'approve' && uploading > 0)}
              onClick={() => setOpen(c.action)}
            >
              {c.action !== 'approve' ? t(ACTION_TEXT[c.action]) : uploading > 0 ? t('上传中…') : resubmit ? t('重新提交') : t('同意')}
            </Button>
          ))}
          {canRestart && (
            <Button id='wf-restart' onClick={() => go('workflow-fill', { code: i.definition_code, from: i.id })}>
              {t('重新发起')}
            </Button>
          )}
        </ActionBar>
      )}

      </>}
      {selection && (
        <Sheet title={button?.name ?? t('操作不可用')} showClose={!button} busy={act.isPending} onClose={() => select(null)}>
          {button && <>
            <View className='sheet-hint'>
              {t(BUSINESS_TARGET_TEXT[button.target])}{button.businessStatus ? ' · ' + button.businessStatus : ''}
            </View>
            {!button.validate && Object.keys(patch).length > 0 && <View className='sheet-hint'>{t('不会提交本次表单修改')}</View>}
            {button.opinion !== 'none' && (
              <Field label={t('审批意见') + (button.opinion === 'required' ? ' *' : '')}>
                <Textarea id='wf-opinion' fixed maxLength={512} value={opinion}
                  onChange={v => setOpinions(old => ({ ...old, ['custom:' + button.id]: v }))} />
              </Field>
            )}
          </>}
          {!!reason && <View className='sheet-error'>{reason}</View>}
          {button && (
            <ConfirmActions confirmText={button.name} tone={danger ? 'danger' : 'default'} busy={act.isPending} disabled={!ready}
              onClose={() => select(null)} onConfirm={() => void submitBusiness()} />
          )}
        </Sheet>
      )}
      {open === 'more' && <MoreSheet buttons={group.more} uploading={uploading > 0} choose={choose} verified={verified} caps={more} onClose={() => setOpen(null)} onPick={openAction} />}
      {open && open !== 'more' && <ActionSheet act={act} verified={verified} alive={alive} report={report}
          draft={ordinary[open] ?? {}} update={v => setOrdinary(prev => ({ ...prev, [open]: { ...prev[open], ...v } }))} key={open} action={open} d={d} resubmit={resubmit && open === 'approve'} uploading={uploading > 0} formBody={formBody} onClose={() => setOpen(null)} onLeave={() => leave(d.my_task_id)} />}
      {dirty && <LeaveGuard />}
    </>
  )
}

function LeaveGuard() {
  const { t } = useTranslation()
  const setBack = useContext(BackHandler)!
  const [resume, setResume] = useState<(() => void) | null>(null)
  const [discard, setDiscard] = useState(false)
  useLayoutEffect(() => {
    if (discard) return
    setBack(() => setResume(() => goBack))
    const stop = watchLeave(t('还有内容没提交'), retry => setResume(() => retry))
    return () => {
      setBack(goBack)
      stop?.()
    }
  }, [setBack, discard, t])
  useEffect(() => {
    if (!discard || !resume) return
    // 微信原生面板收起前会消费 navigateBack，离开本页后也不能误退上一页。
    const page = currentPageKey()
    const timer = setTimeout(() => {
      if (currentPageKey() === page) resume()
    }, process.env.TARO_ENV === 'h5' ? 0 : 250)
    return () => clearTimeout(timer)
  }, [discard, resume])
  if (!resume || discard) return null
  return (
    <ConfirmSheet title={t('还有内容没提交')} tone='danger' cancelText={t('继续填写')} confirmText={t('放弃并离开')}
      onClose={() => setResume(null)} onConfirm={() => setDiscard(true)} />
  )
}

/** 不能做的也画出来（灰的 + 服务端给的原因），不画的话不知道为什么没有 */
function MoreSheet({ buttons, choose, uploading, verified, caps, onClose, onPick }: {
  buttons: BusinessAction[]
  choose: (b: BusinessAction) => void
  uploading: boolean
  verified: boolean
  caps: Capability[]; onClose: () => void; onPick: (a: Action) => void }) {
  const { t } = useTranslation()
  return (
    <Sheet title={t('更多操作')} onClose={onClose}>
      <View className='choices'>
        {buttons.map(b => {
          const disabled = !verified || !isKnownAction(b) || (b.validate && uploading)
          return (
            <View key={b.id} id={`wf-custom-${b.id}`} className={disabled ? 'choice row-disabled' : 'choice'}
              onClick={() => !disabled && choose(b)}>
              <View className={disabled ? 'item muted' : b.style === 'danger' ? 'item danger-text' : 'item'}>{b.name}</View>
              {!disabled && <Chevron />}
            </View>
          )
        })}
        {caps.map((c) => (
          <View key={c.action} id={`more-${c.action}`} className='choice' hoverClass={c.enabled ? 'pressed' : 'none'} onClick={() => verified && c.enabled && onPick(c.action)}>
            <View className={c.enabled ? 'item' : 'item muted'}>
              <View className={c.enabled && DANGER.includes(c.action) ? 'danger-text' : ''}>{t(ACTION_TEXT[c.action])}</View>
              {!c.enabled && c.reason && <View className='row-sub'>{c.reason}</View>}
            </View>
            {c.enabled && <Chevron />}
          </View>
        ))}
      </View>
    </Sheet>
  )
}

function ActionSheet({
  draft, update, onLeave,
  act,
  verified,
  alive,
  report,
  action,
  d,
  resubmit,
  uploading,
  formBody,
  onClose,
}: {
  draft: ActionDraft
  update: (change: ActionDraft) => void
  act: ReturnType<typeof useAct>
  verified: boolean
  alive: { current: boolean }
  report: (fields: Record<string, string>) => void
  action: Action
  d: InstanceDetail
  /** 这次「同意」是被退回后的重新提交 */
  resubmit: boolean
  uploading: boolean
  formBody: (action: Action) => Partial<ActBody>
  onLeave: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [original] = useState(d.my_task_id)
  const lock = useRef(false)
  const need = NEED[action]
  const pending = d.tasks.filter((x) => x.status === 'pending')

  const [expired, setExpired] = useState(false)
  const [picking, setPicking] = useState(false)
  const defaultNode = d.send_back_targets[d.send_back_targets.length - 1]?.node_id
  const { opinion = '', users = [], node = defaultNode, task = draft.initialTask ?? undefined, resume = false, sign = 'before' } = draft
  const setNode = (value: string) => update({ node: value === defaultNode ? undefined : value })
  const setTask = (value: string) => update({ task: value === draft.initialTask ? undefined : value })
  const [error, setError] = useState<string | null>(null)

  const agrees = action === 'approve' || (action === 'add_sign' && sign === 'after')
  const stale = expired || (need.task && draft.initialTask === undefined) || original !== d.my_task_id || !d.capabilities.some(c => c.action === action && c.enabled)
  if (stale && !expired) setExpired(true)
  const ok =
    verified && !stale && canRunAction(d, action, node) &&
    !(agrees && uploading) &&
    (need.opinion !== 'required' || opinion.trim() !== '') && (!need.users || users.length > 0) && (!need.node || !!node) && (!need.task || pending.some(x => x.id === task))

  const submit = async () => {
    if (!ok || lock.current || act.isPending) return
    setError(null)
    const body: ActBody = { action, opinion: opinion.trim() || undefined }
    if (need.users) body.target_user_ids = users.map((u) => u.id)
    if (need.node) Object.assign(body, { target_node_id: node, resume })
    if (need.task) body.task_id = task
    if (need.sign) body.sign_mode = sign
    try {
      // 「在我之后」加签 = 我这一票是同意，要填的一样要填
      if (agrees) Object.assign(body, formBody(action))
      lock.current = true
      await act.mutateAsync(body)
      if (!alive.current) return
      update({ opinion: '', users: [], node: undefined, initialTask: undefined, task: undefined, resume: false, sign: 'before' })
      toast(resubmit ? t('已重新提交') : t(DONE_TEXT[action]))
      if (LEAVE_AFTER.includes(action)) onLeave()
      onClose()
    } catch (err) {
      // 失败可重试。成功时保留锁，直到当前面板卸载。
      lock.current = false
      // 「已被他人处理」之类：留在面板里说原因，详情已经重取了
      const fields = fieldErrors(err)
      if (fields) return report(fields)
      setError(errorText(err))
    }
  }

  if (stale) return (
    <Sheet title={t('操作不可用')} onClose={onClose}>
      <View className='sheet-error'>{error || t('任务已变化，请重新查看。')}</View>
    </Sheet>
  )
  if (picking)
    return (
      <UserPicker
        title={t(USERS_LABEL[action]!)}
        multiple={need.users === 'many'}
        initial={users}
        // 不能给发起人，也不能给这一步已经有份的人（服务端同样会拒）
        exclude={action === 'cc' ? [] : [d.instance.initiator_id, ...pending.map((x) => x.assignee_id)]}
        onClose={() => setPicking(false)}
        onDone={(us) => {
          update({ users: us })
          setPicking(false)
        }}
      />
    )

  const opinionLabel =
    action === 'approve' ? t('审批意见') : action === 'send_back' ? t('退回原因') : need.opinion === 'required' ? t('原因') : t('说明')

  return (
    <ConfirmSheet title={resubmit ? t('重新提交') : t(ACTION_TEXT[action])} hint={HINT[action] && t(HINT[action])}
      confirmText={resubmit ? t('重新提交') : t(ACTION_TEXT[action])} tone={DANGER.includes(action) ? 'danger' : 'default'}
      busy={act.isPending} disabled={!ok} onClose={onClose} onConfirm={() => void submit()}>
      {need.node && (
        <>
          <Field label={t('退回到')}>
            <Choices value={node} onChange={setNode} options={d.send_back_targets.map((x) => ({ value: x.node_id, label: x.name }))} />
          </Field>
          <Field label={t('重新处理之后')}>
            <Choices
              value={resume ? 'me' : 'restart'}
              onChange={v => update({ resume: v === 'me' })}
              options={[
                { value: 'restart', label: t('照常往下走（后面的步骤再审一遍）') },
                { value: 'me', label: t('直接回到我这一步') },
              ]}
            />
          </Field>
        </>
      )}
      {need.sign && (
        <Field label={t('加在')}>
          <Choices
            value={sign}
            onChange={sign => update({ sign })}
            options={[
              { value: 'before', label: t('我之前'), hint: t('他们都同意后，回到我这里再审') },
              { value: 'after', label: t('我之后'), hint: t('我现在就同意，他们都同意后才往下走') },
            ]}
          />
        </Field>
      )}
      {need.task && pending.length > 1 && (
        <Field label={t('改哪一位的待办')}>
          <Choices value={task} onChange={setTask} options={pending.map((x) => ({ value: x.id, label: x.assignee_name, hint: x.node_name }))} />
        </Field>
      )}
      {need.users && (
        <Field label={t(USERS_LABEL[action]!)}>
          <View className='choices'>
            <View id='wf-users' className='choice' hoverClass='pressed' onClick={() => setPicking(true)}>
              <View className={users.length ? 'item' : 'item muted'}>{users.map((u) => u.name).join('、') || t('选择人员')}</View>
              <Chevron />
            </View>
          </View>
        </Field>
      )}
      {need.opinion && (
        <Field label={need.opinion === 'required' ? `${opinionLabel} *` : opinionLabel}>
          <Textarea
            id='wf-opinion'
            fixed
            maxLength={512}
            placeholder={action === 'reject' ? t('驳回时请写明原因') : need.opinion === 'required' ? t('必填') : t('选填')}
            value={opinion}
            onChange={opinion => update({ opinion })}
          />
        </Field>
      )}
      {error && <View className='sheet-error'>{error}</View>}
    </ConfirmSheet>
  )
}

const Field = ({ label, children }: PropsWithChildren<{ label: string }>) => (
  <View className='sheet-field'>
    <View className='field-label'>{label}</View>
    {children}
  </View>
)

function Choices<T extends string>({ value, options, onChange }: { value?: T; options: { value: T; label: string; hint?: string }[]; onChange: (v: T) => void }) {
  return (
    <View className='choices'>
      {options.map((o) => (
        <View key={o.value} className='choice' hoverClass='pressed' onClick={() => onChange(o.value)}>
          <View className='item'>
            <View>{o.label}</View>
            {o.hint && <View className='row-sub'>{o.hint}</View>}
          </View>
          {o.value === value && <Icon name='check' className='on' />}
        </View>
      ))}
    </View>
  )
}
