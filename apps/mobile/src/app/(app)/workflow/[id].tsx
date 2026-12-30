import { ActionBar } from '@/components/ui/action-bar'
import { Banner } from '@/components/ui/feedback'
import { ConfirmSheet, Sheet, SheetClose } from '@/components/ui/sheet'
import { type ActionDraft, beginReassignment, reassignmentExpired, hasWorkflowChanges, lostWorkflowEditRights, retainEditableFields, approvalChanges, activePatch, businessRequest, BUSINESS_TARGET_TEXT, canRunAction, deniedDetail, fieldErrors, isKnownAction, splitActions, uncertain, visibleWorkflowErrors, type BusinessAction, ApiError, editPatch, missingRequired, progressItems } from '@admin/api'
import { formatDateTime } from '@admin/i18n'
import { useIsFocused, useLocalSearchParams, useNavigation, useRouter } from 'expo-router'
import { usePreventRemove } from 'expo-router/react-navigation'
import { ChevronRightIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react-native'
import { useTranslation } from 'react-i18next'
import { useState, useRef, useLayoutEffect } from 'react'
import * as React from 'react'
import { ActivityIndicator, Keyboard, Pressable, RefreshControl, ScrollView, View } from 'react-native'

import { GroupHeader, CheckRow, ListRow } from '@/components/ui/grouped'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Textarea } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Text } from '@/components/ui/text'
import { toast } from '@/components/ui/toast'
import { FormFields, StatusBadge, Progress, UserPicker } from '@/components/workflow'
import { WorkflowForm, useUploads } from '@/components/workflow-form'
import { RecordField } from '@/components/workflow-form-record'
import { useSession } from '@/lib/session'
import {
  ACTION_TEXT,
  DONE_TEXT,
  todoRun,
  useAct,
  useDirectoryUsersByIds,
  useInstance,
  useMarkRead,
  type ActBody,
  type ActionContext,
  type Action,
  type Capability,
  type FormData,
  type InstanceDetail,
} from '@/lib/workflow'

/**
 * 审批详情（#224 2a）：概要 · 申请内容 · 审批进度 · 底部动作栏。
 *
 * ## 🔴 按钮只按能力信封出（同 web，`pages/workflow` 分册第一条）
 *
 * `capabilities` 和执行接口用的是**同一个服务端函数**。这里不根据状态、「我是不是发起人」自己推按钮 ——
 * 推出来的规则迟早和服务端漂移，表现是「按钮在、点了报 409」或者「该有的按钮没有」。
 * `enabled: false` 的也画出来（灰的 + 服务端给的原因），不画的话用户不知道为什么没有。
 *
 * ## 审批人可填的字段 · 被退回后重新提交 · 重新发起（#224 2b）
 *
 * - 这一步有**审批人可填**的字段：表单换成 `WorkflowForm`，带输入框的那几个当场填，同意时只带**改了的**那几个
 * - **被退回到发起人**（我的待办在开始节点上）：同一个表单改内容、重选自选节点的审批人，「同意」叫「重新提交」
 * - 我发起的单**已驳回 / 已撤回**：底部给「重新发起」，内容复制进发起页（这一条照 web 按状态推，接口没有对应的能力项）
 *
 * 必填只在提交那一刻查（`missingRequired`，只查我能填的字段），服务端那份才算数。
 */

/** 每个动作在面板里要填什么。照 web `instance-sheet.tsx: DIALOG`，同意 / 驳回也走面板（手机上没有常驻的意见框） */
type Need = {
  opinion?: 'optional' | 'required'
  users?: 'one' | 'many'
  node?: true
  task?: true
  sign?: true
}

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

/** 动作说明（和 web 的同一批文案） */
const HINT: Partial<Record<Action, string>> = {
  withdraw: '撤回后这张审批单作废，已经审批过的人会收到通知。',
  terminate: '终止后审批立即结束，发起人会收到通知。',
  transfer: '转交后这条待办交给对方处理，你的待办随之结束。',
  cc: '对方会收到通知，并能在「抄送我的」里看到这张单。',
  send_back: '单子回到你选的那一步重新处理，这一步的待办随之结束。退回给发起人时，由发起人改好后重新提交。',
  reassign: '把这条待办交给另一个人处理，不需要原办理人同意。适合办理人离职或长期不在。',
  add_sign: '临时请别人一起审这一步，他们都同意才算数。',
}

/** 办完自己那一步就回列表；撤回 / 催办 / 拿回 / 抄送之后留在详情里看结果（同 web） */
const LEAVE_AFTER: Action[] = ['approve', 'reject', 'transfer', 'send_back', 'add_sign']

/** 底部主按钮。其余的收进「更多」 */
const PRIMARY: Action[] = ['approve', 'reject']

export default function WorkflowDetailScreen() {
  const { id, step } = useLocalSearchParams<{ id: string; step?: string }>()
  const { user } = useSession()
  return <Loader key={`${user?.id}:${id}:${step ?? ''}`} id={id} me={user ? String(user.id) : null} />
}

function Loader({ id, me }: { id: string; me: string | null }) {
  const { t } = useTranslation()
  const visible = useIsFocused()
  const q = useInstance(id, visible, me ?? '')
  const markRead = useMarkRead()
  const [refreshing, setRefreshing] = React.useState(false)

  const d = q.data

  // 打开即已读：办理人记「看过了」（进度里「审批中 · 已读」）；抄送人记抄送已读（角标跟着减）。接口都只记第一次
  const markedFor = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (!d || markedFor.current === d.instance.id) return
    markedFor.current = d.instance.id
    if (d.my_task_id) markRead.mutate({ id: d.instance.id, kind: 'task' })
    if (me && d.ccs.some((c) => c.user_id === me && !c.read_time)) markRead.mutate({ id: d.instance.id, kind: 'cc' })
  }, [d, me, markRead])

  async function onRefresh() {
    setRefreshing(true)
    try {
      await q.refetch()
    } finally {
      setRefreshing(false)
    }
  }

  const [denied, deny] = useState<ApiError | null>(null)
  const problem = denied ?? q.error
  const refresh = async () => (await q.refetch({ throwOnError: true })).data!
  const failure = problem ? (
    <View className="bg-background flex-1 p-ui-lg">
      <Alert variant="destructive" icon={TriangleAlertIcon}>
        <AlertTitle>{t('审批单打不开')}</AlertTitle>
        <AlertDescription>{problem.message}</AlertDescription>
        <Button variant="secondary" size="sm" onPress={() => void q.refetch().then(r => { if (r.isSuccess) deny(null) })} className="mt-ui-sm self-start">
          <Text>{t('重试')}</Text>
        </Button>
      </Alert>
    </View>
  ) : null

  if (denied || deniedDetail(q.error) || (!d && failure)) return failure
  if (!d) {
    return (
      <View className="bg-background flex-1 gap-ui-md p-ui-lg">
        <Skeleton lines={3} className="min-h-ui-row rounded-ui-card" />
        <Skeleton lines={6} className="min-h-ui-row rounded-ui-card" />
        <Skeleton lines={5} className="min-h-ui-row rounded-ui-card" />
      </View>
    )
  }

  // `key` 只认这张单。🔴 不能带上 `my_task_id`（#257 第 1 条）：或签上别人先办了，我再点「同意」→ 409 →
  // `useAct` 重取详情 → `my_task_id` 变成 null → key 变了整个 `Detail` 重挂 → 面板连同里面那句
  // 「已被他人处理」一起消失，什么都没说（硬纪律 9）。「我的待办变了要清掉填了一半的内容」在 `Detail` 里单独做
  return (
    <Detail
      key={`${me}:${d.instance.id}`}
      d={d}
      context={{ me, refresh, deny }}
      me={me}
      verified={q.isEnabled && q.fetchStatus === 'idle' && q.isSuccess}
      retryOnly={q.isEnabled && q.fetchStatus === 'idle' && q.isError && uncertain(q.error)}
      failure={failure}
      refreshing={refreshing}
      onRefresh={onRefresh}
    />
  )
}

function Detail({
  context,
  retryOnly,
  failure,
  verified,
  d,
  me,
  refreshing,
  onRefresh,
}: {
  context: ActionContext
  retryOnly: boolean
  failure: React.ReactElement | null
  verified: boolean
  d: InstanceDetail
  me: string | null
  refreshing: boolean
  onRefresh: () => Promise<void>
}) {
  const { t } = useTranslation()
  const router = useRouter()
  const [sheet, setSheet] = React.useState<Action | 'more' | null>(null)

  const custom = !!d.business_actions?.length
  const caps = d.capabilities.filter(c => Object.prototype.hasOwnProperty.call(ACTION_TEXT, c.action) && !(custom && PRIMARY.includes(c.action)))
  const resubmit = isResubmit(d)
  const editable = React.useMemo(
    () => new Set(Object.entries(d.field_perms).filter(([, p]) => p === 'editable').map(([k]) => k)),
    [d.field_perms],
  )
  // 审批人 / 被退回的发起人改的字段：只存改了的那几个，同意时一起提交
  const [patch, setPatch] = React.useState<FormData>({})
  const merged = React.useMemo(() => ({ ...d.form_data, ...patch }), [d.form_data, patch])
  // 被退回后重新提交：「发起人自选」节点的人（预填上次选的）
  const initialPicks = () => Object.fromEntries((d.select_nodes ?? []).map((n) => [n.id, n.selected]))
  const [picks, setPicks] = React.useState<Record<string, string[]>>(initialPicks)
  const [picking, setPicking] = React.useState<{ id: string; name: string } | null>(null)
  const pickedUsers = useDirectoryUsersByIds(Object.values(picks).flat())
  const scroll = useRef<ScrollView>(null)
  const formTop = useRef(0)
  const positions = useRef<Record<string, number>>({})
  const act = useAct(d, context)
  const alive = useRef(false)
  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const lock = useRef(false)
  const { run } = useLocalSearchParams<{ run?: string }>()
  const navigation = useNavigation()
  const [leaving, setLeaving] = useState<{ task: string | null } | null>(null)
  React.useEffect(() => {
    if (!leaving) return
    let cancelled = false
    async function leave(task: string | null) {
      const result = await todoRun.advance(run, context.me, d.instance.id, task).catch(() => ({ kind: 'error' } as const))
      if (cancelled || !alive.current || !navigation.isFocused() || result.kind === 'stopped') return
      if (result.kind === 'next') {
        const { id, run, step } = result
        router.replace({ pathname: '/workflow/[id]', params: { id, run, step } })
        return
      }
      if (result.kind === 'done') toast.info(t('当前待办已全部办完'))
      if (result.kind === 'changed') toast.info(t('任务已变化，请重新查看。'))
      if (result.kind === 'error') toast.warning(t('无法获取下一张待办，请刷新列表'))
      if (router.canGoBack()) router.back()
      else setLeaving(null)
    }
    // 先让面板和离开拦截卸载，再派发返回，避免原生导航头更新和退栈落在同一帧。
    const frame = requestAnimationFrame(() => void leave(leaving.task))
    return () => { cancelled = true; cancelAnimationFrame(frame) }
  }, [leaving, run, context.me, d.instance.id, navigation, router, t])
  const [selection, select] = useState<{ task: string; id: string; expired?: boolean } | null>(null)
  const [ordinary, setOrdinary] = useState<Partial<Record<Action, ActionDraft>>>({})
  const [generation, setGeneration] = useState(0)
  const uploads = useUploads(generation)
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
    setPicks(initialPicks())
    if (selection) select({ ...selection, expired: true })
    setPicking(null)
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
  const latest = useRef({ d, generation, merged, showForm })
  useLayoutEffect(() => { latest.current = { d, generation, merged, showForm } })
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
    setSheet(null)
    const now = latest.current
    const { errors, first, hasHidden } = visibleWorkflowErrors(now.showForm ? now.d : null, now.merged, fields)
    setErrors(errors)
    if (hasHidden) toast.error(t('有未显示的表单项校验失败，请刷新后重试。'))
    if (first) requestAnimationFrame(() => scroll.current?.scrollTo({ y: Math.max(0, (positions.current[first.id] ?? 0) + formTop.current - 12) }))
  }

  function openAction(action: Action) {
    if (action === 'reassign') {
      setOrdinary(prev => ({ ...prev, reassign: beginReassignment(prev.reassign, d.tasks) }))
    }
    setSheet(action)
  }

  function choose(b: BusinessAction) {
    if (act.isPending || !verified || !d.my_task_id || !isKnownAction(b) || (b.validate && uploads.uploading > 0)) return
    // iOS 键盘已弹出时才挂载面板，KeyboardAvoidingView 收不到此前的显示事件。
    Keyboard.dismiss()
    setSheet(null)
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
  const ready = (verified || sameRequest) && !!button && !(button.validate && uploads.uploading > 0) &&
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
      select(null)
      toast.success(t('操作成功'))
      setLeaving({ task: selection.task })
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

  const nameOf = (id: string) => pickedUsers.data?.find((u) => u.id === id)?.nickname ?? '…'
  const primary = PRIMARY.flatMap((a) => caps.filter((c) => c.action === a))
  const more = caps.filter((c) => !PRIMARY.includes(c.action))
  // 被退回到自己手上：最近那条退回记录说了什么
  const sentBack = resubmit
    ? [...d.records].reverse().find((r) => (r.action === 'send_back' || r.action === 'custom') && r.detail?.to === d.model.root.id)
    : undefined
  const canRestart =
    !!me && d.instance.initiator_id === me && (d.instance.status === 'rejected' || d.instance.status === 'withdrawn')
  const dirty = hasWorkflowChanges(patch, uploads.uploadingHere, opinions, ordinary, picks, initialPicks())
  if (leaving) return <ActivityIndicator />
  const showBar = caps.length > 0 || canRestart || !!group.primary

  return (
    <View className="bg-background flex-1">
      {failure ?? <>
      <ScrollView ref={scroll}
        contentContainerClassName="pb-ui-xl"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        <Summary d={d} />
        {taskChanged && <Banner tone="warning" title={t('任务已变化，请重新查看。')} />}
        {d.business_status ? <Notice text={t('业务状态') + ' · ' + d.business_status} /> : null}
        {unsupported ? <Notice text={t('请更新客户端或在网页端办理。')} /> : null}

        {resubmit ? (
          <View className="mx-ui-lg mt-ui-md">
            <Banner tone="warning" title={t('{{n}} 退回了你的申请', { n: sentBack?.actor_name ?? '' })} testID="wf-sent-back">
              {sentBack?.opinion ? <Text className="text-ui-body">{sentBack.opinion}</Text> : null}
              <Text className="text-ui-secondary">{t('改好之后点「重新提交」，审批从头开始')}</Text>
            </Banner>
          </View>
        ) : !custom && editable.size > 0 ? (
          <Notice text={t('带输入框的字段由你在这一步填写，同意时一起提交')} />
        ) : null}

        <GroupHeader>{t('申请内容')}</GroupHeader>
        {!verified ? <Skeleton lines={3} className="min-h-ui-row rounded-ui-card" /> : showForm ? (
          <View onLayout={e => { formTop.current = e.nativeEvent.layout.y }}>
          <WorkflowForm {...uploads}
            schema={d.form_schema}
            value={merged}
            perms={d.field_perms}
            files={d.files}
            onChange={change}
            errors={errors}
            onPosition={(id, y) => { positions.current[id] = y }}
          />
          </View>
        ) : (
          <FormFields
            RecordField={RecordField}
            fields={d.form_schema.fields.filter((f) => d.field_perms[f.id] !== 'hidden')}
            data={d.form_data}
            files={d.files}
          />
        )}

        {resubmit && (d.select_nodes ?? []).length > 0 ? (
          <>
            <GroupHeader>{t('选择审批人')}</GroupHeader>
            <View className="bg-card mx-ui-lg overflow-hidden rounded-ui-card">
              {d.select_nodes.map((n, i) => {
                const ids = picks[n.id] ?? []
                return (
                  <Pressable
                    key={n.id}
                    onPress={() => setPicking(n)}
                    testID={`wf-resubmit-select-${n.id}`}
                    className={`active:bg-muted flex-row items-center gap-ui-md px-ui-lg py-ui-md ${i > 0 ? 'border-border border-t' : ''}`}
                  >
                    <Text className="flex-1 text-ui-body">{n.name}</Text>
                    <Text className={`max-w-[55%] text-ui-secondary ${ids.length ? '' : 'text-muted-foreground'}`} numberOfLines={1}>
                      {ids.length ? ids.map(nameOf).join('、') : t('去选择')}
                    </Text>
                    <Icon as={ChevronRightIcon} className="text-muted-foreground size-4" />
                  </Pressable>
                )
              })}
            </View>
          </>
        ) : null}

        <GroupHeader>{t('审批进度')}</GroupHeader>
        {/* 被退回给我改：选审批人就在上面，预告要叫我去选；其他人看到的是陈述句（#257 第 3 条） */}
        <Progress items={progressItems(d, t, { audience: resubmit ? 'starter' : 'viewer', formatTime: formatDateTime })} />
      </ScrollView>

      {showBar ? (
        <ActionBar testID="wf-action-bar" more={more.length > 0 || group.more.length > 0 ? {
          testID: 'wf-action-more',
          onPress: () => {
            Keyboard.dismiss()
            setSheet('more')
          },
        } : undefined}>
          {group.primary && (
            <Button className="flex-1" testID={`wf-custom-${group.primary.id}`}
              variant={group.primary.style === 'danger' ? 'reject' : 'primary'}
              disabled={!verified || !isKnownAction(group.primary) || (group.primary.validate && uploads.uploading > 0)}
              onPress={() => choose(group.primary)}>
              {group.primary.name}
            </Button>
          )}
          {primary.map((c) => (
            <Button
              key={c.action}
              variant={c.action === 'approve' ? 'primary' : c.action === 'reject' ? 'reject' : 'secondary'}
              disabled={!verified || !c.enabled || (c.action === 'approve' && uploads.uploading > 0)}
              className="flex-1"
              onPress={() => {
                Keyboard.dismiss()
                setSheet(c.action)
              }}
              testID={`wf-action-${c.action}`}
            >
              {c.action === 'approve' && resubmit ? t('重新提交') : t(ACTION_TEXT[c.action])}
            </Button>
          ))}
          {canRestart ? (
            <Button
              className="flex-1"
              onPress={() =>
                router.push({
                  pathname: '/workflow/start/[code]',
                  params: { code: d.instance.definition_code, from: d.instance.id },
                })
              }
              testID="wf-restart"
            >
              {t('重新发起')}
            </Button>
          ) : null}
        </ActionBar>
      ) : null}

      </>}
      {selection && (button ? (
        <ConfirmSheet onClose={() => select(null)} busy={act.isPending} testID="wf-business-sheet"
          title={button.name} hint={t(BUSINESS_TARGET_TEXT[button.target]) + (button.businessStatus ? ' · ' + button.businessStatus : '')}
          tone={danger ? 'danger' : 'default'} confirmText={button.name} confirmTestID="wf-action-submit"
          disabled={!ready} onConfirm={() => void submitBusiness()}>
          {!button.validate && Object.keys(patch).length > 0 && <Text>{t('不会提交本次表单修改')}</Text>}
          {button.opinion !== 'none' && <Field label={t('审批意见') + (button.opinion === 'required' ? ' *' : '')}>
            <Textarea maxLength={512} testID="wf-action-opinion" value={opinion}
              onChange={v => setOpinions(old => ({ ...old, ['custom:' + button.id]: v }))} />
          </Field>}
          {!!reason && <Text className="text-action-red" testID="wf-action-error">{reason}</Text>}
        </ConfirmSheet>
      ) : (
        <Sheet onClose={() => select(null)} busy={act.isPending} testID="wf-business-sheet">
          <View className="flex-row items-center gap-ui-sm">
            <Text className="flex-1 text-action-red" testID="wf-action-error">{reason}</Text>
            <SheetClose onClose={() => select(null)} busy={act.isPending} />
          </View>
        </Sheet>
      ))}
      <MoreSheet
        buttons={group.more}
        choose={choose}
        uploading={uploads.uploading > 0}
        verified={verified}
        open={sheet === 'more'}
        caps={more}
        onClose={() => setSheet(null)}
        onPick={openAction}
      />
      {sheet && sheet !== 'more' ? (
        <ActionSheet
          key={sheet}
          act={act} verified={verified} alive={alive} report={report}
          draft={ordinary[sheet] ?? {}} update={v => setOrdinary(prev => ({ ...prev, [sheet]: { ...prev[sheet], ...v } }))}
          action={sheet}
          uploading={uploads.uploading > 0}
          detail={d}
          patch={patch}
          picks={picks}
          editable={editable}
          resubmit={resubmit}
          onClose={() => setSheet(null)}
          onDone={(a) => {
            setSheet(null)
            if (LEAVE_AFTER.includes(a)) setLeaving({ task: d.my_task_id })
          }}
        />
      ) : null}
      {picking ? (
        <UserPicker
          open
          multiple
          initial={picks[picking.id] ?? []}
          title={t('{{node}}：选择审批人', { node: picking.name })}
          onClose={() => setPicking(null)}
          onDone={(us) => {
            setPicks((p) => ({ ...p, [picking.id]: us.map((u) => u.id) }))
            setPicking(null)
          }}
        />
      ) : null}
      {dirty && <LeaveGuard />}
    </View>
  )
}

/** 单被退回到发起人：他的那条待办在开始节点上（同 web `isResubmit`） */
function isResubmit(d: InstanceDetail): boolean {
  const mine = d.tasks.find((x) => x.id === d.my_task_id)
  return !!mine && mine.node_id === d.model.root.id
}

function LeaveGuard() {
  const { t } = useTranslation()
  const navigation = useNavigation()
  const [resume, setResume] = useState<(() => void) | null>(null)
  const [discard, setDiscard] = useState(false)
  usePreventRemove(!discard, ({ data }) => {
    setResume(() => () => navigation.dispatch(data.action))
  })
  React.useEffect(() => {
    if (discard) resume?.()
  }, [discard, resume])
  if (!resume || discard) return null
  return (
    <ConfirmSheet testID="wf-leave" title={t('还有内容没提交')} tone="danger"
      cancelText={t('继续填写')} confirmText={t('放弃并离开')}
      onClose={() => setResume(null)} onConfirm={() => setDiscard(true)} />
  )
}

function Summary({ d }: { d: InstanceDetail }) {
  const { t } = useTranslation()
  const i = d.instance
  return (
    <View className="bg-card mx-ui-lg mt-ui-lg gap-ui-sm rounded-ui-card px-ui-lg py-ui-lg" testID={`wf-summary-${i.status}`}>
      <View className="flex-row items-start gap-ui-sm">
        <Text className="flex-1 text-ui-button font-semibold leading-7" testID="wf-title">
          {i.title}
        </Text>
        <StatusBadge status={i.status} />
      </View>
      {i.summary ? <Text className="text-muted-foreground text-ui-secondary leading-5">{i.summary}</Text> : null}
      <View className="gap-ui-xs pt-ui-xs">
        <Meta label={t('申请人')} value={i.initiator_name ?? '—'} />
        <Meta label={t('流程')} value={i.definition_name ?? '—'} />
        <Meta label={t('提交时间')} value={formatDateTime(i.created_time)} />
        {i.finished_time ? <Meta label={t('结束时间')} value={formatDateTime(i.finished_time)} /> : null}
        <Meta label={t('编号')} value={String(i.seq)} mono />
      </View>
    </View>
  )
}

function Meta({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <View className="flex-row gap-ui-md">
      <Text className="text-muted-foreground w-[72px] text-ui-secondary">{label}</Text>
      <Text className={`flex-1 text-ui-secondary ${mono ? 'font-mono' : ''}`}>{value}</Text>
    </View>
  )
}

function Notice({ text }: { text: string }) {
  return (
    <View className="px-ui-lg pt-ui-md">
      <Alert icon={InfoIcon}>
        <AlertDescription>{text}</AlertDescription>
      </Alert>
    </View>
  )
}

/** 「更多」：除同意 / 驳回以外的动作。服务端说不能做的画成灰的并写原因 */
function MoreSheet({
  buttons, choose, uploading, verified,
  open,
  caps,
  onClose,
  onPick,
}: {
  open: boolean
  buttons: BusinessAction[]
  choose: (button: BusinessAction) => void
  uploading: boolean
  verified: boolean
  caps: Capability[]
  onClose: () => void
  onPick: (a: Action) => void
}) {
  const { t } = useTranslation()
  return (
    <Sheet open={open} onClose={onClose} title={t('更多操作')} testID="wf-more">
      <View className="bg-background rounded-ui-card overflow-hidden">
        {buttons.map((b, i) => (
          <ListRow key={b.id} first={i === 0} title={b.name} danger={b.style === 'danger'}
            disabled={!verified || !isKnownAction(b) || (b.validate && uploading)}
            onPress={() => choose(b)} testID={`wf-custom-${b.id}`} />
        ))}
        {caps.map((c, i) => (
          <ListRow key={c.action} first={!buttons.length && i === 0} title={t(ACTION_TEXT[c.action])}
            danger={c.action === 'terminate' || c.action === 'withdraw'}
            disabled={!verified || !c.enabled} arrow={c.enabled} description={!c.enabled && c.reason || undefined}
            onPress={() => onPick(c.action)} testID={`wf-more-${c.action}`} />
        ))}
      </View>
    </Sheet>
  )
}

/** 一个动作的面板：按 `NEED` 收意见 / 选人 / 选退回节点 / 选加签位置，然后提交 */
function ActionSheet({
  draft, update,
  act,
  verified,
  alive,
  report,
  uploading,
  action,
  detail: d,
  patch,
  picks,
  editable,
  resubmit,
  onClose,
  onDone,
}: {
  draft: ActionDraft
  update: (change: ActionDraft) => void
  act: ReturnType<typeof useAct>
  verified: boolean
  alive: { current: boolean }
  report: (fields: Record<string, string>) => void
  action: Action
  uploading: boolean
  detail: InstanceDetail
  patch: FormData
  picks: Record<string, string[]>
  editable: Set<string>
  resubmit: boolean
  onClose: () => void
  onDone: (a: Action) => void
}) {
  const { t } = useTranslation()
  const [original] = useState(d.my_task_id)
  const lock = useRef(false)
  const need = NEED[action]
  const pendingTasks = d.tasks.filter((x) => x.status === 'pending')

  const [expired, setExpired] = useState(false)
  const [picking, setPicking] = useState(false)
  const defaultNode = d.send_back_targets.at(-1)?.node_id
  const { opinion = '', users = [], node = defaultNode, task = draft.initialTask ?? undefined, resume = false, sign = 'before' } = draft
  const setNode = (value: string) => update({ node: value === defaultNode ? undefined : value })
  const setTask = (value: string) => update({ task: value === draft.initialTask ? undefined : value })
  const [error, setError] = React.useState<string | null>(null)

  const stale = expired || (need.task && draft.initialTask === undefined) || original !== d.my_task_id || !d.capabilities.some(c => c.action === action && c.enabled)
  if (stale && !expired) setExpired(true)
  const ok =
    verified && !stale && canRunAction(d, action, node) &&
    !(uploading && (action === 'approve' || (action === 'add_sign' && sign === 'after'))) &&
    (need.opinion !== 'required' || opinion.trim().length > 0) &&
    (!need.users || users.length > 0) &&
    (!need.node || !!node) &&
    (!need.task || pendingTasks.some(x => x.id === task))

  // 转交 / 改办理人 / 加签不能给发起人，也不能给这一步已经有份的人（服务端同样会拒）
  const exclude =
    action === 'transfer' || action === 'reassign' || action === 'add_sign'
      ? [d.instance.initiator_id, ...pendingTasks.map((x) => x.assignee_id)]
      : []

  async function submit() {
    if (!ok || lock.current || act.isPending) return
    setError(null)
    const body: ActBody = { action, opinion: opinion.trim() || undefined }
    if (need.users) body.target_user_ids = users.map((u) => u.id)
    if (need.node && node) {
      body.target_node_id = node
      body.resume = resume
    }
    if (need.task && task) body.task_id = task
    if (need.sign) body.sign_mode = sign
    // 「在我之后」加签 = 我这一票是同意：和同意一样要过本节点的必填、带上我改的字段（同 web）
    if (action === 'approve' || (action === 'add_sign' && sign === 'after')) {
      const { missing, changes } = approvalChanges(d.form_schema, { ...d.form_data, ...patch }, patch, editable)
      if (missing.length) {
        setError(t('请先填写：{{f}}', { f: missing.join('、') }))
        return
      }
      if (Object.keys(changes).length) body.form = changes
      if (action === 'approve' && resubmit && (d.select_nodes ?? []).length) {
        const empty = d.select_nodes.filter((n) => !picks[n.id]?.length)
        if (empty.length) {
          setError(t('请选择审批人：{{n}}', { n: empty.map((n) => n.name).join('、') }))
          return
        }
        body.selected = picks
      }
    }
    try {
      lock.current = true
      await act.mutateAsync(body)
      if (!alive.current) return
      update({ opinion: '', users: [], node: undefined, initialTask: undefined, task: undefined, resume: false, sign: 'before' })
      toast.success(resubmit && action === 'approve' ? t('已重新提交') : t(DONE_TEXT[action]))
      onDone(action)
    } catch (e) {
      // 失败可重试。成功时保留锁，直到当前面板卸载。
      lock.current = false
      // 409「已被他人处理」之类：留在面板里显示原因，详情已经由发送器重取了
      const fields = fieldErrors(e)
      if (fields) return report(fields)
      setError(e instanceof ApiError || e instanceof Error ? e.message : t('操作失败，请稍后重试'))
    }
  }

  if (stale) return (
    <Sheet open onClose={onClose} variant="bottom">
      <View className="flex-row items-center gap-ui-sm">
        <Text className="flex-1 text-action-red">{error || t('任务已变化，请重新查看。')}</Text>
        <SheetClose onClose={onClose} />
      </View>
    </Sheet>
  )

  const opinionLabel =
    action === 'transfer' || action === 'reassign' || action === 'add_sign'
      ? t('说明')
      : action === 'send_back'
        ? t('退回原因')
        : action === 'approve'
          ? t('审批意见')
          : t('原因')

  const actionLabel = resubmit && action === 'approve' ? t('重新提交') : t(ACTION_TEXT[action])
  return (
    <>
      <ConfirmSheet onClose={onClose} busy={act.isPending} testID="wf-action-sheet"
        title={actionLabel} confirmText={actionLabel} confirmTestID="wf-action-submit"
        hint={HINT[action] ? t(HINT[action]) : undefined} disabled={!ok}
        tone={action === 'reject' || action === 'terminate' || action === 'withdraw' ? 'danger' : 'default'}
        onConfirm={() => void submit()}>
        <View className="gap-ui-lg">
          {need.node ? (
            <Field label={t('退回到')}>
              <Choices
                value={node ?? null}
                onChange={setNode}
                options={d.send_back_targets.map((x, i) => ({
                  value: x.node_id,
                  label: x.name,
                  hint: i === 0 ? t('改好后重新提交') : undefined,
                }))}
                testID="wf-back-targets"
              />
            </Field>
          ) : null}
          {need.node ? (
            <Field label={t('重新处理之后')}>
              <Choices
                value={resume ? 'me' : 'restart'}
                onChange={(v) => update({ resume: v === 'me' })}
                options={[
                  { value: 'restart', label: t('照常往下走（后面的步骤再审一遍）') },
                  { value: 'me', label: t('直接回到我这一步') },
                ]}
              />
            </Field>
          ) : null}
          {need.sign ? (
            <Field label={t('加在')}>
              <Choices
                value={sign}
                onChange={(v) => update({ sign: v === 'after' ? 'after' : 'before' })}
                options={[
                  { value: 'before', label: t('我之前'), hint: t('他们都同意后，回到我这里再审') },
                  { value: 'after', label: t('我之后'), hint: t('我现在就同意，他们都同意后才往下走') },
                ]}
                testID="wf-sign-mode"
              />
            </Field>
          ) : null}
          {need.task && pendingTasks.length > 1 ? (
            <Field label={t('改哪一位的待办')}>
              <Choices
                value={task ?? null}
                onChange={setTask}
                options={pendingTasks.map((x) => ({ value: x.id, label: x.assignee_name, hint: x.node_name }))}
              />
            </Field>
          ) : null}
          {need.users ? (
            <Field
              label={
                action === 'cc'
                  ? t('抄送给')
                  : action === 'reassign'
                    ? t('改给')
                    : action === 'add_sign'
                      ? t('请谁一起审')
                      : t('转交给')
              }
            >
              <Pressable
                onPress={() => setPicking(true)}
                testID="wf-action-users"
                className="bg-background active:bg-muted flex-row items-center gap-ui-sm rounded-ui-card px-ui-lg py-ui-md"
              >
                <Text className={`flex-1 text-ui-body ${users.length ? '' : 'text-muted-foreground'}`} numberOfLines={2}>
                  {users.length ? users.map((u) => u.name).join('、') : t('选择人员')}
                </Text>
                <Icon as={ChevronRightIcon} className="text-muted-foreground size-4" />
              </Pressable>
            </Field>
          ) : null}
          {need.opinion ? (
            <Field label={need.opinion === 'required' ? `${opinionLabel} *` : opinionLabel}>
              <Textarea
                value={opinion}
                onChange={opinion => update({ opinion })}
                maxLength={512}
                placeholder={
                  need.opinion === 'required'
                    ? action === 'reject'
                      ? t('驳回时请写明原因')
                      : t('必填')
                    : t('选填')
                }
                testID="wf-action-opinion"
              />
            </Field>
          ) : null}

          {error ? (
            <Text className="text-action-red text-ui-secondary leading-5" testID="wf-action-error">
              {error}
            </Text>
          ) : null}

        </View>
      </ConfirmSheet>
      {need.users && picking ? (
        <UserPicker
          open
          multiple={need.users === 'many'}
          initial={users}
          exclude={exclude}
          title={t(ACTION_TEXT[action])}
          onClose={() => setPicking(false)}
          onDone={(picked) => {
            update({ users: picked })
            setPicking(false)
          }}
        />
      ) : null}
    </>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View className="gap-ui-sm">
      <Text className="text-muted-foreground text-ui-secondary">{label}</Text>
      {children}
    </View>
  )
}

function Choices({
  value,
  onChange,
  options,
  testID,
}: {
  value: string | null
  onChange: (v: string) => void
  options: { value: string; label: string; hint?: string }[]
  testID?: string
}) {
  return (
    <View className="bg-background overflow-hidden rounded-ui-card" testID={testID}>
      {options.map(o => (
        <CheckRow key={o.value} title={o.label} description={o.hint} checked={o.value === value}
          testID={testID ? `${testID}-${o.value}` : undefined} onPress={() => onChange(o.value)} />
      ))}
    </View>
  )
}
