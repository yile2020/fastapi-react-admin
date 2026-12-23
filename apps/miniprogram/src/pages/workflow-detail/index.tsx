import { Text, Textarea, View } from '@tarojs/components'
import { useRouter } from '@tarojs/taro'
import { type PropsWithChildren, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { progressItems } from '@admin/api'
import { formatDateTime } from '@admin/i18n'

import { GroupHeader, GroupNote } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { Badge, Btn, Chevron, ErrorBlock, Icon, Sheet, Skeletons } from '@/components/ui'
import { FormFields, type Picked, Track, UserPicker } from '@/components/workflow'
import { errorText } from '@/lib/api'
import { goBack, toast } from '@/lib/nav'
import { useMe } from '@/lib/session'
import {
  type ActBody,
  type Action,
  ACTION_TEXT,
  type Capability,
  DONE_TEXT,
  type InstanceDetail,
  keepsKey,
  newKey,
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
  const q = useInstance(id)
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

  if (d) return <Detail d={d} />
  if (q.isError) return <ErrorBlock title={t('审批单打不开')} message={q.error.message} onRetry={() => void q.refetch()} />
  return <Skeletons n={3} />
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

function Detail({ d }: { d: InstanceDetail }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState<Action | 'more' | null>(null)
  const i = d.instance

  // 按钮只按服务端给的 `capabilities` 出，不自己从状态推：推出来的规则迟早和服务端对不上
  const primary = (['reject', 'approve'] as const).flatMap((a) => d.capabilities.filter((c) => c.action === a))
  const more = d.capabilities.filter((c) => c.action !== 'approve' && c.action !== 'reject')

  // 填表单的页面还没做。这一步要填字段、或单子被退回给我改时，「同意」会漏交内容，所以不给点并说明去哪办
  const mine = d.tasks.find((x) => x.id === d.my_task_id)
  const resubmit = mine?.node_id === d.model.root.id && !!mine
  const needsForm = !!mine && (resubmit || Object.values(d.field_perms).includes('editable'))

  return (
    <>
      <View className='column body'>
        <View className='card'>
          <View className='wf-head'>
            <Text id='wf-title' className='wf-title'>
              {i.title}
            </Text>
            <Badge tone={STATUS_TONE[i.status]}>{t(STATUS_TEXT[i.status])}</Badge>
          </View>
          {i.summary && <View className='item-body'>{i.summary}</View>}
          <Meta label={t('申请人')} value={i.initiator_name ?? '—'} />
          <Meta label={t('流程')} value={i.definition_name ?? '—'} />
          <Meta label={t('提交时间')} value={formatDateTime(i.created_time)} />
          {i.finished_time && <Meta label={t('结束时间')} value={formatDateTime(i.finished_time)} />}
          <Meta label={t('编号')} value={String(i.seq)} />
        </View>
        {needsForm && (
          <GroupNote>
            {resubmit ? t('这张单被退回给你修改，请到网页端或手机 App 里改好后重新提交。') : t('这一步有内容要你填写，请到网页端或手机 App 里办理。')}
          </GroupNote>
        )}

        <GroupHeader>{t('申请内容')}</GroupHeader>
        <FormFields fields={d.form_schema.fields} data={d.form_data} files={d.files} />

        <GroupHeader>{t('审批进度')}</GroupHeader>
        <Track items={progressItems(d, t, { audience: resubmit ? 'starter' : 'viewer', formatTime: formatDateTime })} />
      </View>

      {d.capabilities.length > 0 && (
        <View className='bottom-bar'>
          <View className='column bottom-bar-body wf-bar'>
            {more.length > 0 && (
              <View id='wf-more' className='wf-more' hoverClass='pressed' onClick={() => setOpen('more')}>
                <Icon name='ellipsis' className='fg' />
                {primary.length === 0 && <Text>{t('更多操作')}</Text>}
              </View>
            )}
            {primary.map((c) => (
              <Btn
                key={c.action}
                id={`wf-${c.action}`}
                variant={c.action === 'approve' ? 'primary' : 'outline'}
                disabled={!c.enabled || (c.action === 'approve' && needsForm)}
                onClick={() => setOpen(c.action)}
              >
                {t(ACTION_TEXT[c.action])}
              </Btn>
            ))}
          </View>
        </View>
      )}

      {open === 'more' && <MoreSheet caps={more} onClose={() => setOpen(null)} onPick={setOpen} />}
      {open && open !== 'more' && <ActionSheet key={open} action={open} d={d} needsForm={needsForm} onClose={() => setOpen(null)} />}
    </>
  )
}

const Meta = ({ label, value }: { label: string; value: string }) => (
  <View className='wf-meta'>
    <Text className='wf-meta-label'>{label}</Text>
    <Text className='wf-meta-value'>{value}</Text>
  </View>
)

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

function ActionSheet({ action, d, needsForm, onClose }: { action: Action; d: InstanceDetail; needsForm: boolean; onClose: () => void }) {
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
  const key = useRef('')

  const ok =
    (need.opinion !== 'required' || opinion.trim() !== '') && (!need.users || users.length > 0) && (!need.node || !!node) && (!need.task || !!task)

  const submit = async () => {
    setError(null)
    key.current ||= newKey()
    const body: ActBody = { action, key: key.current, opinion: opinion.trim() || undefined }
    if (need.users) body.target_user_ids = users.map((u) => u.id)
    if (need.node) Object.assign(body, { target_node_id: node, resume: resume === 'me' })
    if (need.task) body.task_id = task
    if (need.sign) body.sign_mode = sign
    try {
      await act.mutateAsync(body)
      toast(t(DONE_TEXT[action]))
      onClose()
      if (LEAVE_AFTER.includes(action)) goBack()
    } catch (err) {
      // 「已被他人处理」之类：留在面板里说原因，详情已经重取了
      setError(errorText(err))
      if (!keepsKey(err)) key.current = ''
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
    <Sheet title={t(ACTION_TEXT[action])} hint={HINT[action] && t(HINT[action])} busy={act.isPending} onClose={onClose}>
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
              // 「我之后」= 我这一票是同意，要填表单时同样办不了
              ...(needsForm ? [] : [{ value: 'after' as const, label: t('我之后'), hint: t('我现在就同意，他们都同意后才往下走') }]),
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
          {t('确认{{a}}', { a: t(ACTION_TEXT[action]) })}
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
