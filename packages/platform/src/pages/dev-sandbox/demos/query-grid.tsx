import { useMemo, useState } from 'react'
import {
  columnVisibilityFeature, columnSizingFeature, columnOrderingFeature, tableFeatures, useTable,
} from '@tanstack/react-table'
import { DataGrid } from '@admin/ui/components/data-grid'
import { QueryBar, emptyQuery, toQueryParams, type FilterField } from '@admin/ui/components/query-bar'

const rows = [
  { name: '海岸书店', city: '青岛', orders: 28 },
  { name: '山间咖啡', city: '杭州', orders: 16 },
  { name: '海风花房', city: '厦门', orders: 12 },
  { name: '松林工坊', city: '青岛', orders: 9 },
]
const fields: FilterField[] = [
  { key: 'name', label: '客户', type: 'text', defaultVisible: true, placeholder: '试试输入「海」' },
]
const features = tableFeatures({ columnVisibilityFeature, columnSizingFeature, columnOrderingFeature })
const columns = [
  { accessorKey: 'name', header: '客户', size: 140 },
  { accessorKey: 'city', header: '城市', size: 100 },
  { accessorKey: 'orders', header: '订单数', size: 90 },
]

export function QueryGrid() {
  const [draft, setDraft] = useState(() => emptyQuery(fields))
  const [applied, setApplied] = useState(draft)
  const term = String(toQueryParams(applied, fields).name ?? '').trim()
  const data = useMemo(() => rows.filter(row => row.name.includes(term)), [term])
  const table = useTable({ features, data, columns, getRowId: row => row.name })

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <QueryBar
        fields={fields} value={draft} onChange={setDraft} applied={applied}
        onSearch={setApplied} onReset={() => setApplied(emptyQuery(fields))}
        advanced={false}
      />
      <DataGrid table={table} emptyMessage="没有匹配的客户"
        toolbar={<span aria-live="polite">共 {data.length} 位客户</span>} />
    </div>
  )
}
