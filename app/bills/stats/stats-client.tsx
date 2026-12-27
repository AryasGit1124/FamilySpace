'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'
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
  fetchCategoryBreakdown,
  fetchMonthlySummary,
  fetchStatBillsPage,
  fetchSubcategoryBucketStats,
  type BillCategory,
  type CategoryBreakdownRow,
  type StatBucketRow,
} from '@/lib/supabase-queries'
import { cn } from '@/lib/utils'

/** 账单统计：时间日历（年 → 月 → 日）+ 分类统计（一级 → 二级 → 明细） */
type Direction = 'expense' | 'income'
type View = 'calendar' | 'category'

const WEEK_LABELS = ['日', '一', '二', '三', '四', '五', '六']
const MONTH_LABELS = ['1 月', '2 月', '3 月', '4 月', '5 月', '6 月', '7 月', '8 月', '9 月', '10 月', '11 月', '12 月']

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

const percent = (value: number, total: number) =>
  total > 0 ? `${((value / total) * 100).toFixed(1)}%` : '0%'

/** 统一下拉外观：手机上撑满格子，点按面积更大 */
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

/** 登记人多选：点击展开浮层勾选，空选 = 全部 */
function CreatorPicker({
  options,
  value,
  onChange,
}: {
  options: string[]
  value: string[]
  onChange: (next: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  const label =
    value.length === 0 ? '全部登记人' : value.length === 1 ? value[0] : `登记人 ${value.length} 人`

  const toggle = (name: string) =>
    onChange(value.includes(name) ? value.filter((item) => item !== name) : [...value, name])

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        aria-label="登记人"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex h-9 w-full items-center justify-between gap-1 rounded-lg border bg-card px-2 text-xs font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span className="truncate">{label}</span>
        <ChevronDown
          className={cn('h-3 w-3 shrink-0 transition-transform', open && 'rotate-180')}
        />
      </button>
      {open && (
        <div className="absolute left-0 right-0 z-40 mt-1 max-h-64 overflow-y-auto rounded-lg border bg-card p-1 shadow-lg">
          <button
            type="button"
            onClick={() => onChange([])}
            className={cn(
              'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs',
              value.length === 0 ? 'bg-muted font-semibold' : 'text-muted-foreground',
            )}
          >
            全部登记人
            {value.length === 0 && <Check className="h-3 w-3" />}
          </button>
          {options.map((name) => {
            const checked = value.includes(name)
            return (
              <button
                key={name}
                type="button"
                onClick={() => toggle(name)}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs',
                  checked ? 'bg-muted font-semibold' : '',
                )}
              >
                <span className="truncate">{name}</span>
                {checked && <Check className="h-3 w-3 shrink-0" />}
              </button>
            )
          })}
          {options.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">暂无登记人</p>
          )}
        </div>
      )}
    </div>
  )
}

export function StatsClient() {
  const today = useMemo(() => {
    const now = new Date()
    return {
      key: `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`,
      monthKey: `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`,
      year: String(now.getFullYear()),
    }
  }, [])

  // 共享筛选
  const [years, setYears] = useState<string[]>([])
  const [categories, setCategories] = useState<BillCategory[]>([])
  const [creators, setCreators] = useState<string[]>([])
  const [year, setYear] = useState(today.year)
  /** 选中的登记人（多选，空数组 = 全部） */
  const [pickedCreators, setPickedCreators] = useState<string[]>([])
  const [direction, setDirection] = useState<Direction>('expense')

  const [view, setView] = useState<View>('calendar')

  // 日历视图：分类筛选 + 月 / 日下钻
  const [categoryId, setCategoryId] = useState('')
  const [subCategoryId, setSubCategoryId] = useState('')
  const [month, setMonth] = useState<number | null>(null)
  const [day, setDay] = useState<string | null>(null)
  const [buckets, setBuckets] = useState<StatBucketRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // 分类视图：月度筛选 + 金额筛选 + 一级 / 二级下钻
  const [catMonth, setCatMonth] = useState('all')
  /** 金额下限（筛大额账单），'' = 不限 */
  const [catMinAmount, setCatMinAmount] = useState('')
  const [catTopId, setCatTopId] = useState<string | null>(null)
  const [catSubId, setCatSubId] = useState<string | null>(null)
  const [catRows, setCatRows] = useState<CategoryBreakdownRow[]>([])
  const [catLoading, setCatLoading] = useState(false)
  const [catError, setCatError] = useState('')

  // 明细列表（两个视图共用）+ 原始数据弹窗
  const [detailRows, setDetailRows] = useState<StatBill[]>([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [detailEmptyHint, setDetailEmptyHint] = useState('没有记录')
  const [activeBill, setActiveBill] = useState<StatBill | null>(null)
  const [rawData, setRawData] = useState<Record<string, string> | null>(null)
  const [rawLoading, setRawLoading] = useState(false)
  const [rawError, setRawError] = useState('')

  const directionLabel = direction === 'expense' ? '支出' : '收入'

  // 基础数据：年份 / 分类 / 登记人
  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const [nextYears, nextCategories, nextCreators] = await Promise.all([
          fetchBillStatYears(),
          fetchBillCategories(),
          fetchBillStatCreators(),
        ])
        if (!active) return
        setYears(nextYears)
        setCategories(nextCategories)
        setCreators(nextCreators)
      } catch (err) {
        if (active) setError(describeBillError(err))
      }
    })()
    return () => {
      active = false
    }
  }, [])

  const topCategories = useMemo(() => categories.filter((item) => !item.parent_id), [categories])
  // 统计口径里没有分类的账单并入「其他」一级分类，钻取时也要把它们带出来
  const uncategorizedTopId = useMemo(
    () => categories.find((item) => !item.parent_id && item.name === '其他')?.id ?? null,
    [categories],
  )
  const categoryById = useMemo(
    () => new Map(categories.map((item) => [item.id, item])),
    [categories],
  )
  const yearOptions = useMemo(() => {
    const set = new Set(years)
    set.add(today.year)
    set.add(year)
    return [...set].sort((a, b) => Number(b) - Number(a))
  }, [years, year, today.year])
  const subCategoryOptions = useMemo(
    () =>
      categories
        .filter((item) => (categoryId ? item.parent_id === categoryId : Boolean(item.parent_id)))
        .map((item) => ({
          id: item.id,
          label: categoryId
            ? item.name
            : `${categoryById.get(item.parent_id ?? '')?.name ?? ''}·${item.name}`,
        })),
    [categories, categoryId, categoryById],
  )
  const effectiveCategoryId = subCategoryId || categoryId

  // 日历视图聚合
  useEffect(() => {
    if (view !== 'calendar') return
    let active = true
    setLoading(true)
    setError('')
    void (async () => {
      try {
        const nextRows = subCategoryId
          ? await fetchSubcategoryBucketStats({
              year,
              month,
              subCategoryId,
              creators: pickedCreators,
              granularity: month ? 'day' : 'month',
            })
          : await fetchMonthlySummary({
              year,
              month: month ? String(month) : 'all',
              granularity: month ? 'day' : 'month',
              categoryIds: categoryId ? [...categorySubtreeIds(categories, categoryId)] : null,
              creators: pickedCreators,
            })
        if (!active) return
        setBuckets(nextRows)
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
  }, [view, year, month, categoryId, subCategoryId, pickedCreators, categories])

  // 分类视图聚合
  useEffect(() => {
    if (view !== 'category' || catSubId) return
    let active = true
    setCatLoading(true)
    setCatError('')
    void (async () => {
      try {
        const nextRows = await fetchCategoryBreakdown({
          year,
          month: catMonth,
          creators: pickedCreators,
          topId: catTopId,
          minAmount: catMinAmount ? Number(catMinAmount) : null,
        })
        if (!active) return
        setCatRows(nextRows)
      } catch (err) {
        if (!active) return
        setCatRows([])
        setCatError(
          isMissingBillTable(err)
            ? '账单数据表还没创建，请先在 Supabase 执行建表脚本。'
            : describeBillError(err),
        )
      } finally {
        if (active) setCatLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [view, year, catMonth, catMinAmount, pickedCreators, catTopId, catSubId])

  // 明细列表的目标：日历的某一天，或分类视图的某个二级分类
  const detailTarget = useMemo(() => {
    if (view === 'calendar' && day) {
      return { kind: 'day' as const, date: day }
    }
    if (view === 'category' && catSubId) {
      // 点到的 id 就是当前一级分类，说明点的是「未细分」那一行
      if (catSubId === catTopId) {
        return {
          kind: 'catTop' as const,
          id: catSubId,
          includeUncategorized: catSubId === uncategorizedTopId,
        }
      }
      return { kind: 'catSub' as const, id: catSubId }
    }
    return null
  }, [view, day, catSubId, catTopId, uncategorizedTopId])

  useEffect(() => {
    if (!detailTarget) {
      setDetailRows([])
      setDetailError('')
      return
    }
    let active = true
    setDetailLoading(true)
    setDetailError('')
    setDetailEmptyHint(
      detailTarget.kind === 'day' ? `这天没有${directionLabel}记录` : `这个分类没有${directionLabel}记录`,
    )
    void (async () => {
      try {
        const nextRows = await fetchStatBillsPage({
          year,
          ...(detailTarget.kind === 'day'
            ? { date: detailTarget.date, categoryId: effectiveCategoryId || null }
            : detailTarget.kind === 'catTop'
              ? {
                  month: catMonth,
                  // 收入全部归「其他」且不区分细分类，收入方向下钻时直接按方向取全部
                  exactTopId:
                    detailTarget.includeUncategorized && direction === 'income'
                      ? null
                      : detailTarget.id,
                  includeUncategorized: detailTarget.includeUncategorized,
                }
              : { month: catMonth, exactSubId: detailTarget.id }),
          creators: pickedCreators,
          nature: direction,
          // 分类视图的金额下限筛选同样作用在明细上，保证和上方分类合计同口径
          minAmount:
            detailTarget.kind !== 'day' && catMinAmount ? Number(catMinAmount) : undefined,
          offset: 0,
          limit: 200,
        })
        if (!active) return
        setDetailRows(nextRows)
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
  }, [
    detailTarget,
    year,
    catMonth,
    catMinAmount,
    effectiveCategoryId,
    pickedCreators,
    direction,
    directionLabel,
  ])

  // 原始数据弹窗：按 id 单独取 raw_data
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

  const catValueOf = useCallback(
    (row: CategoryBreakdownRow) =>
      direction === 'expense' ? row.total_expense : row.total_income,
    [direction],
  )
  const catCountOf = useCallback(
    (row: CategoryBreakdownRow) =>
      direction === 'expense' ? row.expense_count : row.income_count,
    [direction],
  )
  const catTotal = useMemo(
    () => catRows.reduce((sum, row) => sum + catValueOf(row), 0),
    [catRows, catValueOf],
  )
  // 收入一律归「其他」，其它一级分类收入恒为 0，列表里不显示空行
  const visibleCatRows = useMemo(
    () => catRows.filter((row) => catValueOf(row) !== 0),
    [catRows, catValueOf],
  )
  // 进入明细层后 catRows 仍停在上层（二级列表），用它取当前二级分类的真实合计与笔数
  const catSubRow = useMemo(
    () => (catSubId ? catRows.find((row) => row.category_id === catSubId) ?? null : null),
    [catRows, catSubId],
  )

  // 分类视图的金额筛选提示（拼在副标题末尾）
  const catAmountLabel = catMinAmount ? ` · ≥${Number(catMinAmount)} 元` : ''

  const subtitle =
    view === 'calendar'
      ? day
        ? `${day.slice(0, 4)} 年 ${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日 · ${directionLabel}明细`
        : month
          ? `${year} 年 ${month} 月 · ${directionLabel} · 点击某天查看明细`
          : `${year} 年 · ${directionLabel} · 点击月份查看每天`
      : catSubId
        ? `${categoryById.get(catSubId)?.name ?? '未匹配分类'} · ${directionLabel}明细${catAmountLabel}`
        : catTopId
          ? `${categoryById.get(catTopId)?.name ?? ''} · ${directionLabel}二级分类${catAmountLabel}`
          : `${year} 年${catMonth !== 'all' ? ` ${Number(catMonth)} 月` : ''} · 按${directionLabel}分类统计${catAmountLabel}`

  return (
    <>
      <PageHeader title="账单统计" subtitle={subtitle} />

      {/* Tab：时间日历 / 分类统计，两个视图共享筛选栏与明细弹窗 */}
      <div className="mx-3 mb-3 flex rounded-xl bg-muted p-0.5 md:mx-5">
        {([
          ['calendar', '时间日历'],
          ['category', '分类统计'],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setView(key)
              if (key === 'calendar') {
                setCatTopId(null)
                setCatSubId(null)
              } else {
                setMonth(null)
                setDay(null)
              }
            }}
            className={cn(
              'flex-1 rounded-lg py-1.5 text-xs font-medium transition-colors',
              view === key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="space-y-3 px-3 pb-10 md:px-5">
        {/* 筛选栏 */}
        <div className="space-y-2 rounded-xl border bg-card/60 p-2">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <FilterSelect
              ariaLabel="年份"
              value={year}
              onChange={(value) => {
                setYear(value)
                setMonth(null)
                setDay(null)
                setCatTopId(null)
                setCatSubId(null)
              }}
            >
              {yearOptions.map((option) => (
                <option key={option} value={option}>
                  {option} 年
                </option>
              ))}
            </FilterSelect>

            {view === 'calendar' ? (
              <>
                <FilterSelect
                  ariaLabel="一级分类"
                  value={categoryId}
                  onChange={(value) => {
                    setCategoryId(value)
                    setSubCategoryId('')
                    setDay(null)
                  }}
                >
                  <option value="">全部一级分类</option>
                  {topCategories.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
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
              </>
            ) : (
              <>
                <FilterSelect
                  ariaLabel="月份"
                  value={catMonth}
                  onChange={(value) => {
                    setCatMonth(value)
                    setCatTopId(null)
                    setCatSubId(null)
                  }}
                >
                  <option value="all">全部月份</option>
                  {MONTH_LABELS.map((label, index) => (
                    <option key={label} value={pad2(index + 1)}>
                      {label}
                    </option>
                  ))}
                </FilterSelect>

                <FilterSelect
                  ariaLabel="金额筛选"
                  value={catMinAmount}
                  onChange={(value) => {
                    setCatMinAmount(value)
                    setCatTopId(null)
                    setCatSubId(null)
                  }}
                >
                  <option value="">不限金额</option>
                  <option value="100">≥ 100 元</option>
                  <option value="500">≥ 500 元</option>
                  <option value="1000">≥ 1,000 元</option>
                  <option value="2000">≥ 2,000 元</option>
                  <option value="5000">≥ 5,000 元</option>
                  <option value="10000">≥ 10,000 元</option>
                </FilterSelect>
              </>
            )}

            <CreatorPicker
              options={creators}
              value={pickedCreators}
              onChange={(next) => {
                setPickedCreators(next)
                setDay(null)
                setCatTopId(null)
                setCatSubId(null)
              }}
            />
          </div>

          <div className="flex rounded-lg bg-muted p-0.5">
            {(['expense', 'income'] as Direction[]).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => {
                  setDirection(value)
                  setDay(null)
                  setCatSubId(null)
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

        {/* ===================== 日历视图 ===================== */}
        {view === 'calendar' && (
          <>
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
                <Loader2 className="size-4 animate-spin" /> 加载中…
              </div>
            ) : day ? (
              <DetailList
                rows={detailRows}
                loading={detailLoading}
                error={detailError}
                emptyHint={detailEmptyHint}
                categoryById={categoryById}
                onPick={setActiveBill}
              />
            ) : month ? (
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
                        key === today.monthKey && 'ring-1 ring-primary/40',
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
          </>
        )}

        {/* ===================== 分类视图 ===================== */}
        {view === 'category' && (
          <>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1">
                {(catTopId || catSubId) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (catSubId) setCatSubId(null)
                      else setCatTopId(null)
                    }}
                    className="flex items-center gap-0.5 rounded-lg px-1 py-0.5 text-xs text-muted-foreground hover:bg-muted"
                  >
                    <ChevronLeft className="size-3.5" aria-hidden="true" />
                    {catSubId ? (categoryById.get(catTopId ?? '')?.name ?? '返回') : '一级分类'}
                  </button>
                )}
                <span className="text-sm font-semibold">
                  {catSubId
                    ? categoryById.get(catSubId)?.name ?? '未匹配分类'
                    : catTopId
                      ? `${categoryById.get(catTopId)?.name ?? ''} · 二级`
                      : `${year} 年${catMonth !== 'all' ? ` ${Number(catMonth)} 月` : ''}`}
                </span>
              </div>
              <span className="text-xs text-muted-foreground">
                {catSubId
                  ? catSubRow
                    ? `合计 ${money(catValueOf(catSubRow))} · ${catCountOf(catSubRow)} 笔`
                    : '合计 计算中…'
                  : catLoading
                    ? '合计 计算中…'
                    : `合计 ${money(catTotal)}`}
              </span>
            </div>

            {catError && (
              <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {catError}
              </p>
            )}

            {catSubId ? (
              <DetailList
                rows={detailRows}
                loading={detailLoading}
                error={detailError}
                emptyHint={detailEmptyHint}
                categoryById={categoryById}
                onPick={setActiveBill}
                footer={
                  catSubRow && catCountOf(catSubRow) > detailRows.length
                    ? `共 ${catCountOf(catSubRow)} 笔，这里按时间倒序只显示最近 ${detailRows.length} 笔；合计以上方金额为准`
                    : ''
                }
              />
            ) : catLoading && catRows.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> 加载中…
              </div>
            ) : visibleCatRows.length === 0 ? (
              <p className="rounded-xl border border-dashed py-16 text-center text-sm text-muted-foreground">
                这个范围没有{directionLabel}记录
              </p>
            ) : (
              <ul className="space-y-2">
                {visibleCatRows.map((row) => {
                  const category = categoryById.get(row.category_id)
                  // 二级视图里出现「一级分类自己」，说明这些行没有细分到二级
                  const isUnsplit = Boolean(catTopId) && row.category_id === catTopId
                  const value = catValueOf(row)
                  return (
                    <li key={row.category_id}>
                      <button
                        type="button"
                        onClick={() => {
                          if (catTopId) setCatSubId(row.category_id)
                          else setCatTopId(row.category_id)
                        }}
                        className="flex w-full items-center gap-3 rounded-xl border bg-card px-3 py-2.5 text-left transition-colors hover:border-primary/50 hover:bg-muted/40"
                      >
                        <span className="text-lg">{category?.icon || '📁'}</span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            {category?.name ?? '未匹配分类'}
                            {isUnsplit && (
                              <span className="ml-1 text-[10px] text-muted-foreground">（未细分）</span>
                            )}
                          </p>
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {catCountOf(row)} 笔 · 占比 {percent(value, catTotal)}
                          </p>
                        </div>
                        <span
                          className={cn(
                            'shrink-0 text-sm font-semibold tabular-nums',
                            direction === 'income' ? 'text-emerald-600' : 'text-foreground',
                          )}
                        >
                          {direction === 'income' ? '+' : '-'}
                          {value.toFixed(2)}
                        </span>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground/50" aria-hidden="true" />
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </div>

      {/* 单条明细：原始数据弹窗 */}
      <Dialog open={Boolean(activeBill)} onOpenChange={(open) => !open && setActiveBill(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">明细详情</DialogTitle>
            <DialogDescription className="text-xs">导入时保留的原始字段</DialogDescription>
          </DialogHeader>
          {activeBill && (
            <div className="text-sm">
              {rawLoading ? (
                <p className="flex items-center gap-1.5 py-6 text-xs text-muted-foreground">
                  <Loader2 className="size-3 animate-spin" /> 加载中…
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

/** 明细列表：日历的日视图与分类的二级视图共用 */
function DetailList({
  rows,
  loading,
  error,
  emptyHint,
  categoryById,
  onPick,
  footer,
}: {
  rows: StatBill[]
  loading: boolean
  error: string
  emptyHint: string
  categoryById: Map<string, BillCategory>
  onPick: (bill: StatBill) => void
  /** 列表被截断时的说明（如「共 557 笔，仅显示最近 200 笔」） */
  footer?: string
}) {
  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> 加载中…
      </div>
    )
  }
  if (error) {
    return (
      <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
        {error}
      </p>
    )
  }
  if (rows.length === 0) {
    return (
      <p className="rounded-xl border border-dashed py-16 text-center text-sm text-muted-foreground">
        {emptyHint}
      </p>
    )
  }
  return (
    <ul className="space-y-2">
      {rows.map((bill) => {
        const main = bill.category_id ? categoryById.get(bill.category_id) : undefined
        const sub = bill.subcategory_id ? categoryById.get(bill.subcategory_id) : undefined
        const categoryName = sub?.name ?? main?.name
        const tag = sourceTag(bill.source ?? '')
        const nature = bill.transaction_nature ?? 'expense'
        const amount = Number(bill.net_amount ?? 0)
        const time = bjDateTime(bill.trade_time ?? '')
        return (
          <li key={bill.id}>
            <button
              type="button"
              onClick={() => onPick(bill)}
              className="flex w-full items-start gap-3 rounded-xl border bg-card px-3 py-2.5 text-left transition-colors hover:border-primary/50 hover:bg-muted/40"
            >
              <span className="w-10 shrink-0 pt-0.5 text-[11px] tabular-nums text-muted-foreground">
                {time.slice(5, 10)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{bill.commodity?.trim() || '（无摘要）'}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1">
                  {categoryName && (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {categoryIcon(sub ?? main ?? null)} {categoryName}
                    </span>
                  )}
                  {bill.creator_name && (
                    <span className={cn('rounded px-1.5 py-0.5 text-[10px]', creatorTagClass(bill.creator_name))}>
                      {bill.creator_name}
                    </span>
                  )}
                  {tag && (
                    <span className={cn('rounded px-1.5 py-0.5 text-[10px]', tag.className)}>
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
      {footer ? (
        <li className="rounded-xl border border-dashed px-3 py-2 text-center text-[11px] text-muted-foreground">
          {footer}
        </li>
      ) : null}
    </ul>
  )
}
