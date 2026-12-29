import { Text, Textarea, View } from '@tarojs/components'
import { useDidHide, useDidShow, useRouter } from '@tarojs/taro'
import { type PropsWithChildren, type ReactElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { editPatch, formRules, type FormData, isEmpty, missingRequired, progressItems } from '@admin/api'
import { formatDateTime } from '@admin/i18n'

import { GroupHeader } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { Badge, Btn, Chevron, ErrorBlock, Icon, Sheet, Skeletons } from '@/components/ui'
import { FormFields, type Picked, PickNodes, Track, UserPicker } from '@/components/workflow'
import { WorkflowForm } from '@/components/workflow-form'
import { RecordField } from '@/components/workflow-form-record'
import { errorText } from '@/lib/api'
import { go, goBack, toast } from '@/lib/nav'
import { useMe } from '@/lib/session'
import {
  type ActBody,
  type Action,
  ACTION_TEXT,
  type Capability,
  DONE_TEXT,
  type InstanceDetail,
  STATUS_TEXT,
  STATUS_TONE,
  useAct,
  useInstance,
  useMarkInstanceRead,
} from '@/lib/workflow'

import './index.css'

export default function WorkflowDetailPage() {
  const { t } = useTranslation()
  return (
    <Screen title={t('审批详情')}>
      <Loader />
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

  const failure = q.isError ? <ErrorBlock title={t('审批单打不开')} message={q.error.message} onRetry={() => void q.refetch()} /> : null
  if (!d) return failure ?? <Skeletons n={3} />
  return <Detail key={`${me?.id}:${id}`} d={d} verified={q.isEnabled && q.fetchStatus === 'idle'} failure={failure} />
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

function Detail({ d, verified, failure }: { d: InstanceDetail; verified: boolean; failure: ReactElement | null }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState<Action | 'more' | null>(null)
  const me = useMe()
  const i = d.instance

  // 按钮只按服务端给的 `capabilities` 出，不自己从状态推：推出来的规则迟早和服务端对不上
  const custom = !!d.business_actions?.length
  const primary = (['reject', 'approve'] as const).flatMap((a) => d.capabilities.filter((c) => c.action === a))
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
  const [uploading, setUploading] = useState(0)
  // 服务端现在的值走 ref：附件传完的回调是开始上传那一刻的闭包
  const serverRef = useRef(d.form_data)
  useLayoutEffect(() => {
    serverRef.current = d.form_data
  })
  // 我的待办变了（别人办了 / 又轮到我）：填了一半的作废。打开着的面板不动，它要留着把原因说出来
  const [taskOf, setTaskOf] = useState(d.my_task_id)
  if (taskOf !== d.my_task_id) {
    setTaskOf(d.my_task_id)
    setPatch({})
    setPicks(lastPicks())
  }

  // 确认失败只显示错误；保留同一账号、同一任务尚未提交的编辑，供重试后继续。
  if (failure) return failure

  /** 同意（和「在我之后」加签）要一起交的内容；还有没填的就抛出要说的话 */
  const formBody = (action: Action): Partial<ActBody> => {
    const missing = Object.values(missingRequired(d.form_schema, merged, editable))
    if (missing.length > 0) throw new Error(t('请先填写：{{f}}', { f: missing.join('、') }))
    const { inactive } = formRules(d.form_schema, merged)
    const changes = Object.fromEntries(Object.entries(patch).filter(([id]) => editable.has(id) && !inactive.has(id)))
    const body: Partial<ActBody> = Object.keys(changes).length > 0 ? { form: changes } : {}
    if (action !== 'approve' || nodes.length === 0) return body
    const empty = nodes.filter((n) => !picks[n.id]?.length)
    if (empty.length > 0) throw new Error(t('请选择审批人：{{n}}', { n: empty.map((n) => n.name).join('、') }))
    return { ...body, selected: picks }
  }

  // 标题多半就是「谁的什么申请」，标题里有的不再说一遍
  const who = [i.initiator_name, i.definition_name].filter((x) => x && !i.title.includes(x)).join(' · ')
  const hasFields = d.form_schema.fields.some((f) => f.type !== 'description' && d.field_perms[f.id] !== 'hidden' && !isEmpty(d.form_data[f.id]))

  return (
    <>
      <View className='column body'>
        <View className='card'>
          <View id='wf-title' className='wf-title'>
            {i.title}
          </View>
          {/* 审批走到哪和业务办到哪是两件事：徽标只说审批，业务状态自带名字跟在后面 */}
          <View className='wf-status'>
            <Badge tone={STATUS_TONE[i.status]}>{t(STATUS_TEXT[i.status])}</Badge>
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

        {custom && <View className='banner wf-gap'>{t('此任务包含业务按钮，请使用新版 Web 办理。')}</View>}
        {resubmit ? (
          <View id='wf-sent-back' className='banner banner-warn wf-gap'>
            <View className='banner-title'>{t('{{n}} 退回了你的申请', { n: sentBack?.actor_name ?? '' })}</View>
            {sentBack?.opinion && <View>{sentBack.opinion}</View>}
            <View>{t('改好之后点「重新提交」，审批从头开始')}</View>
          </View>
        ) : !custom && editable.size > 0 ? (
          <View className='banner wf-gap'>{t('带输入框的字段由你在这一步填写，同意时一起提交')}</View>
        ) : null}

        <GroupHeader>{t('申请内容')}</GroupHeader>
        {!verified ? <Skeletons n={1} /> : !custom && editable.size > 0 ? (
          <WorkflowForm
            fields={d.form_schema.fields}
            value={merged}
            perms={d.field_perms}
            files={d.files}
            // 🔴 只记真改过的（#403）：把可填的全带上，会签时会把别人刚改的值盖回去
            onChange={(v, id) => setPatch((p) => editPatch(p, id, v[id], serverRef.current))}
            onUploading={(n) => setUploading((x) => x + n)}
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
        <Track items={progressItems(d, t, { audience: resubmit ? 'starter' : 'viewer', formatTime: formatDateTime })} />
      </View>

      {(primary.length > 0 || more.length > 0 || canRestart) && (
        <View className='bottom-bar'>
          <View className='column bottom-bar-body wf-bar'>
            {more.length > 0 && (
              <View id='wf-more' className={primary.length === 0 && !canRestart ? 'wf-more wf-more-only' : 'wf-more'} hoverClass='pressed' onClick={() => setOpen('more')}>
                <Icon name='ellipsis' className='fg' />
                {primary.length === 0 && !canRestart && <Text>{t('更多操作')}</Text>}
              </View>
            )}
            {primary.map((c) => (
              <Btn
                key={c.action}
                id={`wf-${c.action}`}
                variant={c.action === 'approve' ? 'primary' : 'outline'}
                disabled={!c.enabled || (c.action === 'approve' && uploading > 0)}
                onClick={() => setOpen(c.action)}
              >
                {c.action !== 'approve' ? <Text className={c.enabled ? 'danger-text' : ''}>{t(ACTION_TEXT[c.action])}</Text> : uploading > 0 ? t('上传中…') : resubmit ? t('重新提交') : t('同意')}
              </Btn>
            ))}
            {canRestart && (
              <Btn id='wf-restart' onClick={() => go('workflow-fill', { code: i.definition_code, from: i.id })}>
                {t('重新发起')}
              </Btn>
            )}
          </View>
        </View>
      )}

      {open === 'more' && <MoreSheet caps={more} onClose={() => setOpen(null)} onPick={setOpen} />}
      {open && open !== 'more' && <ActionSheet key={open} action={open} d={d} resubmit={resubmit && open === 'approve'} uploading={uploading > 0} formBody={formBody} onClose={() => setOpen(null)} />}
    </>
  )
}

/** 不能做的也画出来（灰的 + 服务端给的原因），不画的话不知道为什么没有 */
function MoreSheet({ caps, onClose, onPick }: { caps: Capability[]; onClose: () => void; onPick: (a: Action) => void }) {
  const { t } = useTranslation()
  return (
    <Sheet title={t('更多操作')} onClose={onClose}>
      <View className='choices'>
        {caps.map((c) => (
          <View key={c.action} id={`more-${c.action}`} className='choice' hoverClass={c.enabled ? 'pressed' : 'none'} onClick={() => c.enabled && onPick(c.action)}>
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
  action,
  d,
  resubmit,
  uploading,
  formBody,
  onClose,
}: {
  action: Action
  d: InstanceDetail
  /** 这次「同意」是被退回后的重新提交 */
  resubmit: boolean
  uploading: boolean
  formBody: (action: Action) => Partial<ActBody>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const act = useAct(d.instance.id)
  const need = NEED[action]
  const pending = d.tasks.filter((x) => x.status === 'pending')

  const [opinion, setOpinion] = useState('')
  const [users, setUsers] = useState<Picked[]>([])
  const [picking, setPicking] = useState(false)
  const [node, setNode] = useState(d.send_back_targets.at(-1)?.node_id)
  const [resume, setResume] = useState<'restart' | 'me'>('restart')
  const [task, setTask] = useState(pending.length === 1 ? pending[0].id : undefined)
  const [sign, setSign] = useState<'before' | 'after'>('before')
  const [error, setError] = useState<string | null>(null)

  const agrees = action === 'approve' || (action === 'add_sign' && sign === 'after')
  const ok =
    !(agrees && uploading) &&
    (need.opinion !== 'required' || opinion.trim() !== '') && (!need.users || users.length > 0) && (!need.node || !!node) && (!need.task || !!task)

  const submit = async () => {
    setError(null)
    const body: ActBody = { action, opinion: opinion.trim() || undefined }
    if (need.users) body.target_user_ids = users.map((u) => u.id)
    if (need.node) Object.assign(body, { target_node_id: node, resume: resume === 'me' })
    if (need.task) body.task_id = task
    if (need.sign) body.sign_mode = sign
    try {
      // 「在我之后」加签 = 我这一票是同意，要填的一样要填
      if (agrees) Object.assign(body, formBody(action))
      await act.mutateAsync(body)
      toast(resubmit ? t('已重新提交') : t(DONE_TEXT[action]))
      onClose()
      if (LEAVE_AFTER.includes(action)) goBack()
    } catch (err) {
      // 「已被他人处理」之类：留在面板里说原因，详情已经重取了
      setError(errorText(err))
    }
  }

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
          setUsers(us)
          setPicking(false)
        }}
      />
    )

  const opinionLabel =
    action === 'approve' ? t('审批意见') : action === 'send_back' ? t('退回原因') : need.opinion === 'required' ? t('原因') : t('说明')

  return (
    <Sheet title={resubmit ? t('重新提交') : t(ACTION_TEXT[action])} hint={HINT[action] && t(HINT[action])} busy={act.isPending} onClose={onClose}>
      {need.node && (
        <>
          <Field label={t('退回到')}>
            <Choices value={node} onChange={setNode} options={d.send_back_targets.map((x) => ({ value: x.node_id, label: x.name }))} />
          </Field>
          <Field label={t('重新处理之后')}>
            <Choices
              value={resume}
              onChange={setResume}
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
            onChange={setSign}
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
            className='textarea'
            fixed
            maxlength={512}
            placeholder={action === 'reject' ? t('驳回时请写明原因') : need.opinion === 'required' ? t('必填') : t('选填')}
            placeholderClass='placeholder'
            value={opinion}
            onInput={(e) => setOpinion(e.detail.value)}
          />
        </Field>
      )}
      {error && <View className='sheet-error'>{error}</View>}
      <View className='sheet-actions'>
        <Btn id='wf-submit' variant={DANGER.includes(action) ? 'danger' : 'primary'} busy={act.isPending} disabled={!ok} onClick={() => void submit()}>
          {resubmit ? t('确认重新提交') : t('确认{{a}}', { a: t(ACTION_TEXT[action]) })}
        </Btn>
      </View>
    </Sheet>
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
