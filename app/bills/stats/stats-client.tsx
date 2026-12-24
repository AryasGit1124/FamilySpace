'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, Loader2 } from 'lucide-react'
import { PageHeader } from '@/components/page-header'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  bjDateTime,
  creatorTagClass,
  describeBillError,
  isMissingBillTable,
  sourceTag,
  type StatBill,
} from '@/lib/bills'
import { categorySubtreeIds } from '@/lib/bill-stats'
import {
  categoryIcon,
  fetchBillCategories,
  fetchBillRawData,
  fetchBillStatCreators,
  fetchBillStatYears,
  fetchMonthlySummary,
  fetchStatBillsPage,
  fetchSubcategoryBucketStats,
  type BillCategory,
  type StatBucketRow,
} from '@/lib/supabase-queries'
import { cn } from '@/lib/utils'

/** 账单日历：年 → 月 → 日 三级下钻，最后落到当天明细 */
type Direction = 'expense' | 'income'

const WEEK_LABELS = ['日', '一', '二', '三', '四', '五', '六']

const pad2 = (value: number) => String(value).padStart(2, '0')

const money = (value: number) => `¥${value.toFixed(2)}`

/** 日历格子里的紧凑金额：过百不留小数，避免撑破格子 */
const cellMoney = (value: number) =>
  value >= 1000 ? `¥${Math.round(value)}` : value >= 100 ? `¥${value.toFixed(0)}` : `¥${value.toFixed(2)}`

/** 某月的日历格子（周日起头），前后空位用 null 占位 */
function buildMonthCells(year: number, month: number): (string | null)[] {
  const lead = new Date(year, month - 1, 1).getDay()
  const daysInMonth = new Date(year, month, 0).getDate()
  const cells: (string | null)[] = Array.from({ length: lead }, () => null)
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push(`${year}-${pad2(month)}-${pad2(day)}`)
  }
  while (cells.length % 7 !== 0) cells.push(null)
  return cells
}

/** 下拉筛选：原生 select，移动端自带滚轮，省掉额外弹层 */
function FilterSelect({
  value,
  onChange,
  children,
  ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  children: React.ReactNode
  ariaLabel: string
}) {
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-label={ariaLabel}
      className="h-9 w-full rounded-lg border bg-card px-2 text-xs font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {children}
    </select>
  )
}

export function StatsClient() {
  const today = useMemo(() => {
    const now = new Date()
    return {
      key: `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`,
      year: String(now.getFullYear()),
    }
  }, [])

  const [years, setYears] = useState<string[]>([])
  const [categories, setCategories] = useState<BillCategory[]>([])
  const [creators, setCreators] = useState<string[]>([])

  const [year, setYear] = useState(today.year)
  const [direction, setDirection] = useState<Direction>('expense')
  const [categoryId, setCategoryId] = useState('')
  const [subCategoryId, setSubCategoryId] = useState('')
  const [creator, setCreator] = useState('')

  /** null 表示年视图（看 12 个月），有值表示月视图 */
  const [month, setMonth] = useState<number | null>(null)
  /** 选中的某一天 YYYY-MM-DD，进入当天明细 */
  const [day, setDay] = useState<string | null>(null)

  const [buckets, setBuckets] = useState<StatBucketRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [detailRows, setDetailRows] = useState<StatBill[]>([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  /** 弹出框展示的单条明细 */
  const [activeBill, setActiveBill] = useState<StatBill | null>(null)
  /** 弹窗里的原始行数据（bill_dwd.raw_data），打开时按需拉取 */
  const [rawData, setRawData] = useState<Record<string, string> | null>(null)
  const [rawLoading, setRawLoading] = useState(false)
  const [rawError, setRawError] = useState('')

  useEffect(() => {
    if (!activeBill) {
      setRawData(null)
      setRawError('')
      return
    }
    let active = true
    setRawData(null)
    setRawError('')
    setRawLoading(true)
    void (async () => {
      try {
        const data = await fetchBillRawData(activeBill.id)
        if (active) setRawData(data)
      } catch (err) {
        if (active) setRawError(describeBillError(err))
      } finally {
        if (active) setRawLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [activeBill])

  // 筛选项：年份 / 一级分类 / 登记人
  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const [yearList, categoryList, creatorList] = await Promise.all([
          fetchBillStatYears(),
          fetchBillCategories(),
          fetchBillStatCreators(),
        ])
        if (!active) return
        setYears(yearList)
        setCategories(categoryList)
        setCreators(creatorList)
      } catch (err) {
        if (active) setError(describeBillError(err))
      }
    })()
    return () => {
      active = false
    }
  }, [])

  const topCategories = useMemo(
    () => categories.filter((category) => !category.parent_id),
    [categories],
  )
  const categoryById = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  )
  const yearOptions = useMemo(() => {
    const set = new Set(years)
    set.add(today.year)
    set.add(year)
    return [...set].sort((a, b) => Number(b) - Number(a))
  }, [years, year, today.year])

  /** 二级分类选项：选了一级就只列它的子类，否则列全部子类并带上级前缀 */
  const subCategoryOptions = useMemo(() => {
    return categories
      .filter((category) => (categoryId ? category.parent_id === categoryId : !!category.parent_id))
      .map((category) => ({
        id: category.id,
        label: categoryId
          ? category.name
          : `${categoryById.get(category.parent_id ?? '')?.name ?? ''}·${category.name}`,
      }))
  }, [categories, categoryId, categoryById])

  /** 实际生效的分类筛选：二级优先 */
  const effectiveCategoryId = subCategoryId || categoryId

  // 年视图按月聚合，月视图按日聚合。
  // 用 active 标记丢弃过期响应：切换筛选时旧请求可能更晚返回，不能让它覆盖新结果。
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    void (async () => {
      try {
        // 二级分类：统计 RPC 只认一级分类，改走明细表本地汇总
        const rows = subCategoryId
          ? await fetchSubcategoryBucketStats({
              year,
              month,
              subCategoryId,
              creator,
              granularity: month ? 'day' : 'month',
            })
          : await fetchMonthlySummary({
              year,
              month: month ? String(month) : 'all',
              granularity: month ? 'day' : 'month',
              categoryIds: categoryId ? [...categorySubtreeIds(categories, categoryId)] : null,
              creator,
            })
        if (!active) return
        setBuckets(rows)
      } catch (err) {
        if (!active) return
        setBuckets([])
        setError(
          isMissingBillTable(err)
            ? '账单数据表还没创建，请先在 Supabase 执行建表脚本。'
            : describeBillError(err),
        )
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [year, month, categoryId, subCategoryId, creator, categories])

  // 选中某天时，取这一天的明细列表
  useEffect(() => {
    if (!day) {
      setDetailRows([])
      setDetailError('')
      return
    }
    let active = true
    setDetailLoading(true)
    setDetailError('')
    void (async () => {
      try {
        const rows = await fetchStatBillsPage({
          year,
          date: day,
          categoryId: effectiveCategoryId || null,
          creator,
          nature: direction,
          offset: 0,
          limit: 200,
        })
        if (!active) return
        setDetailRows(rows)
      } catch (err) {
        if (!active) return
        setDetailRows([])
        setDetailError(describeBillError(err))
      } finally {
        if (active) setDetailLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [day, year, effectiveCategoryId, creator, direction])

  /** 当前口径下的金额：支出或收入 */
  const valueOf = useCallback(
    (row: StatBucketRow) => (direction === 'expense' ? row.total_expense : row.total_income),
    [direction],
  )

  const bucketMap = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of buckets) map.set(row.bucket, valueOf(row))
    return map
  }, [buckets, valueOf])

  const scopeTotal = useMemo(
    () => buckets.reduce((sum, row) => sum + valueOf(row), 0),
    [buckets, valueOf],
  )

  const monthCells = useMemo(
    () => (month ? buildMonthCells(Number(year), month) : []),
    [year, month],
  )

  const maxDayValue = useMemo(() => {
    let max = 0
    for (const key of monthCells) {
      if (!key) continue
      max = Math.max(max, bucketMap.get(key) ?? 0)
    }
    return max
  }, [monthCells, bucketMap])

  const directionLabel = direction === 'expense' ? '支出' : '收入'

  const subtitle = day
    ? `${day.slice(0, 4)} 年 ${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日 · ${directionLabel}明细`
    : month
      ? `${year} 年 ${month} 月 · ${directionLabel} · 点击某天查看明细`
      : `${year} 年 · ${directionLabel} · 点击月份查看每天`

  return (
    <>
      <PageHeader title="账单日历" subtitle={subtitle} />

      <div className="space-y-3 px-3 pb-10 md:px-5">
        {/* 筛选：年份 / 一级分类 / 二级分类 / 登记人 / 收支
            手机上排成两列，宽屏一行铺开 */}
        <div className="space-y-2 rounded-xl border bg-card/60 p-2">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <FilterSelect
              ariaLabel="年份"
              value={year}
              onChange={(value) => {
                setYear(value)
                setMonth(null)
                setDay(null)
              }}
            >
              {yearOptions.map((option) => (
                <option key={option} value={option}>
                  {option} 年
                </option>
              ))}
            </FilterSelect>

            <FilterSelect
              ariaLabel="一级分类"
              value={categoryId}
              onChange={(value) => {
                setCategoryId(value)
                // 换了一级分类，原来的二级分类不再适用
                setSubCategoryId('')
                setDay(null)
              }}
            >
              <option value="">全部一级分类</option>
              {topCategories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </FilterSelect>

            <FilterSelect
              ariaLabel="二级分类"
              value={subCategoryId}
              onChange={(value) => {
                setSubCategoryId(value)
                setDay(null)
              }}
            >
              <option value="">全部二级分类</option>
              {subCategoryOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </FilterSelect>

            <FilterSelect
              ariaLabel="登记人"
              value={creator}
              onChange={(value) => {
                setCreator(value)
                setDay(null)
              }}
            >
              <option value="">全部登记人</option>
              {creators.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </FilterSelect>
          </div>

          <div className="flex rounded-lg bg-muted p-0.5">
            {(['expense', 'income'] as Direction[]).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => {
                  setDirection(value)
                  setDay(null)
                }}
                className={cn(
                  'flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                  direction === value
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground',
                )}
              >
                {value === 'expense' ? '支出' : '收入'}
              </button>
            ))}
          </div>
        </div>

        {/* 层级标题：年 / 月 / 日 + 当前口径合计 */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1">
            {(month !== null || day !== null) && (
              <button
                type="button"
                onClick={() => {
                  if (day) setDay(null)
                  else setMonth(null)
                }}
                className="flex items-center gap-0.5 rounded-lg px-1 py-0.5 text-xs text-muted-foreground hover:bg-muted"
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
                {day ? `${month} 月` : `${year} 年`}
              </button>
            )}
            <span className="text-sm font-semibold">
              {day
                ? `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日`
                : month
                  ? `${year} 年 ${month} 月`
                  : `${year} 年`}
            </span>
          </div>
          <span className="text-xs text-muted-foreground">
            {loading
              ? '合计 计算中…'
              : day
                ? `合计 ${money(bucketMap.get(day) ?? 0)}`
                : `合计 ${money(scopeTotal)}`}
          </span>
        </div>

        {error && (
          <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}

        {loading && buckets.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            加载中…
          </div>
        ) : day ? (
          /* ── 第三级：当天明细 ── */
          detailLoading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              加载中…
            </div>
          ) : detailError ? (
            <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              {detailError}
            </p>
          ) : detailRows.length === 0 ? (
            <p className="rounded-xl border border-dashed py-16 text-center text-sm text-muted-foreground">
              这天没有{directionLabel}记录
            </p>
          ) : (
            <ul className="space-y-2">
              {detailRows.map((bill) => {
                const main = bill.category_id ? categoryById.get(bill.category_id) : undefined
                const sub = bill.subcategory_id
                  ? categoryById.get(bill.subcategory_id)
                  : undefined
                const categoryName = sub?.name ?? main?.name
                const tag = sourceTag(bill.source)
                const nature = bill.transaction_nature ?? 'expense'
                const amount = Number(bill.net_amount ?? 0)
                const time = bjDateTime(bill.trade_time ?? '')
                return (
                  <li key={bill.id}>
                    <button
                      type="button"
                      onClick={() => setActiveBill(bill)}
                      className="flex w-full items-start gap-3 rounded-xl border bg-card px-3 py-2.5 text-left transition-colors hover:border-primary/50 hover:bg-muted/40"
                    >
                      <span className="w-10 shrink-0 pt-0.5 text-[11px] tabular-nums text-muted-foreground">
                        {time.slice(11, 16)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">
                          {bill.commodity?.trim() || '（无摘要）'}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {categoryName && (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {categoryIcon(sub ?? main ?? null)} {categoryName}
                            </span>
                          )}
                          {bill.creator_name && (
                            <span
                              className={cn(
                                'rounded px-1.5 py-0.5 text-[10px]',
                                creatorTagClass(bill.creator_name),
                              )}
                            >
                              {bill.creator_name}
                            </span>
                          )}
                          {tag && (
                            <span
                              className={cn('rounded px-1.5 py-0.5 text-[10px]', tag.className)}
                            >
                              {tag.label}
                            </span>
                          )}
                        </div>
                      </div>
                      <span
                        className={cn(
                          'shrink-0 pt-0.5 text-sm font-semibold tabular-nums',
                          nature === 'income' ? 'text-emerald-600' : 'text-foreground',
                        )}
                      >
                        {nature === 'income' ? '+' : '-'}
                        {amount.toFixed(2)}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )
        ) : month ? (
          /* ── 第二级：当月每天 ── */
          <div className="rounded-xl border bg-card p-2">
            <div className="grid grid-cols-7 pb-1">
              {WEEK_LABELS.map((label) => (
                <span
                  key={label}
                  className="py-1 text-center text-[11px] font-medium text-muted-foreground"
                >
                  {label}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {monthCells.map((key, index) => {
                if (!key) return <span key={`empty-${index}`} className="min-h-14" />
                const value = bucketMap.get(key) ?? 0
                const isMax = value > 0 && value === maxDayValue
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDay(key)}
                    className={cn(
                      'flex min-h-14 flex-col items-center justify-center rounded-lg py-1 transition-colors',
                      value > 0 ? 'hover:bg-muted' : 'hover:bg-muted/60',
                      isMax && 'bg-rose-50',
                      key === today.key && 'ring-1 ring-primary/50',
                    )}
                  >
                    <span className="text-[11px] text-muted-foreground">
                      {Number(key.slice(8, 10))}
                    </span>
                    <span
                      className={cn(
                        'mt-0.5 text-[11px] font-semibold tabular-nums',
                        isMax
                          ? 'text-rose-600'
                          : value > 0
                            ? 'text-foreground'
                            : 'text-muted-foreground/50',
                      )}
                    >
                      {value > 0 ? cellMoney(value) : '—'}
                    </span>
                  </button>
                )
              })}
            </div>
            <p className="px-1 pt-2 text-[11px] text-muted-foreground">
              本月最高的一天以红色标出，点击任意日期查看明细
            </p>
          </div>
        ) : (
          /* ── 第一级：全年 12 个月 ── */
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
            {Array.from({ length: 12 }, (_, index) => index + 1).map((value) => {
              const key = `${year}-${pad2(value)}`
              const amount = bucketMap.get(key) ?? 0
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMonth(value)}
                  className={cn(
                    'rounded-xl border bg-card px-2.5 py-2.5 text-left transition-colors hover:border-primary/60',
                    key === today.key.slice(0, 7) && 'ring-1 ring-primary/40',
                  )}
                >
                  <p className="text-[11px] text-muted-foreground">{value} 月</p>
                  <p
                    className={cn(
                      'mt-1 text-sm font-semibold tabular-nums',
                      amount > 0 ? 'text-foreground' : 'text-muted-foreground/50',
                    )}
                  >
                    {amount > 0 ? cellMoney(amount) : '—'}
                  </p>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* 单条明细：弹出框展示这条数据的全部字段 */}
      <Dialog open={!!activeBill} onOpenChange={(open) => !open && setActiveBill(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">明细详情</DialogTitle>
            <DialogDescription className="text-xs">导入时保留的原始字段</DialogDescription>
          </DialogHeader>

          {activeBill && (
            <div className="text-sm">
              {/* raw_data 已经包含这条记录的全部字段，不再重复展示结构化字段 */}
              {rawLoading ? (
                <p className="flex items-center gap-1.5 py-6 text-xs text-muted-foreground">
                  <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                  加载中…
                </p>
              ) : rawError ? (
                <p className="py-6 text-xs text-destructive">{rawError}</p>
              ) : !rawData ? (
                <p className="py-6 text-xs text-muted-foreground">
                  这条记录没有原始数据（手动录入或导入时未保留）
                </p>
              ) : (
                <div className="max-h-[60vh] space-y-1.5 overflow-y-auto">
                  {Object.entries(rawData).map(([key, value]) => (
                    <div
                      key={key}
                      className="flex items-start justify-between gap-4 border-b border-dashed py-1.5 last:border-b-0"
                    >
                      <span className="shrink-0 text-xs text-muted-foreground">{key}</span>
                      <span className="min-w-0 break-all text-right text-[13px] text-foreground">
                        {value}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
