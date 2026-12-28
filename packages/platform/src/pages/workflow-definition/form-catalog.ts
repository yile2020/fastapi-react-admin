import {
  IconAlignLeft,
  IconCalendar,
  IconCalendarEvent,
  IconCash,
  IconChevronDown,
  IconCircleDot,
  IconClock,
  IconForms,
  IconHash,
  IconInfoCircle,
  IconLink,
  IconListCheck,
  IconPaperclip,
  IconPhone,
  IconPhoto,
  IconSection,
  IconSitemap,
  IconTable,
  IconUser,
} from '@tabler/icons-react'

import type { FieldType, FormField } from '../workflow/api'
import { newId } from '../workflow/flow-edit'

type Control = Pick<FormField, 'type' | 'label' | 'widget'> & { icon: typeof IconForms }
export const FIELD_TYPES: Control[] = [
  { type: 'text', label: '单行文本', icon: IconForms },
  { type: 'textarea', label: '多行文本', icon: IconAlignLeft },
  { type: 'number', label: '数字', icon: IconHash },
  { type: 'amount', label: '金额', icon: IconCash },
  { type: 'select', widget: 'radio', label: '单选', icon: IconCircleDot },
  { type: 'multiselect', label: '多选', icon: IconListCheck },
  { type: 'select', label: '下拉选择', icon: IconChevronDown },
  { type: 'date', label: '日期', icon: IconCalendar },
  { type: 'time', label: '时间', icon: IconClock },
  { type: 'phone', label: '电话', icon: IconPhone },
  { type: 'daterange', label: '日期区间', icon: IconCalendarEvent },
  { type: 'user', label: '人员', icon: IconUser },
  { type: 'dept', label: '部门', icon: IconSitemap },
  { type: 'relation', label: '关联记录', icon: IconLink },
  { type: 'table', label: '明细表', icon: IconTable },
  { type: 'attachment', widget: 'image', label: '图片', icon: IconPhoto },
  { type: 'attachment', label: '附件', icon: IconPaperclip },
  { type: 'description', widget: 'section', label: '分组标题', icon: IconSection },
  { type: 'description', label: '说明文字', icon: IconInfoCircle },
]

export function controlOf(f: FormField) {
  return FIELD_TYPES.find((c) => c.type === f.type && (c.widget ?? null) === (f.widget ?? null))
}

export function blankField(type: FieldType, label: string, t: (key: string) => string, widget?: FormField['widget']): FormField {
  const f: FormField = {
    id: newId('f'),
    type,
    label,
    required: false,
    widget,
    width: ['textarea', 'daterange', 'table', 'attachment', 'description'].includes(type) ? 2 : 1,
  }
  if (type === 'select' || type === 'multiselect')
    f.options = [
      { label: t('选项 1'), value: 'opt1' },
      { label: t('选项 2'), value: 'opt2' },
    ]
  if (type === 'amount') f.precision = 2
  if (type === 'relation') f.source = 'my_approved'
  if (type === 'table') f.columns = [{ id: newId('c'), type: 'text', label: t('项目'), required: true }]
  if (type === 'description' && !widget) f.content = t('在这里写给填写人的说明')
  return f
}

export function _i18nExtractionAnchors(t: (k: string) => string) {
  return [
    t('单行文本'),
    t('多行文本'),
    t('数字'),
    t('金额'),
    t('日期'),
    t('日期区间'),
    t('单选'),
    t('多选'),
    t('人员'),
    t('部门'),
    t('明细表'),
    t('附件'),
    t('说明文字'),
    t('下拉选择'),
    t('电话'),
    t('时间'),
    t('图片'),
    t('关联记录'),
    t('分组标题'),
  ]
}
