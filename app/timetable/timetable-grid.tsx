'use client'

import { useEffect, useMemo, useState } from 'react'
import { CalendarDays, Loader2, Plus } from 'lucide-react'
import { useAuth } from '@/components/auth-provider'
import { PageHeader } from '@/components/page-header'
import { AddScheduleDialog, type ScheduleEditData } from '@/components/settings/add-schedule-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { isoDayOfWeek, todayStr } from '@/lib/dates'
import { weekdays, type Weekday } from '@/lib/mock-data'
import {
  SEASONS,
  collectScheduleYears,
  getSeasonRange,
  scheduleOverlapsSeason,
  seasonOfDate,
  type SeasonKey,
} from '@/lib/seasons'
import { addMinutes, mapColorToTint, timeOnly } from '@/lib/supabase-adapter'
import { deleteSchedule, fetchSchedulesWithTasks } from '@/lib/supabase-queries'
import { cn } from '@/lib/utils'

export type TimetableRow = {
  id: string
  subject_id: string | null
  task_id: string | null
  day_of_week: number
  start_time: string // "14:30:00"
  duration_minutes: number
  location: string | null
  /** 开课日期 YYYY-MM-DD */
  start_date: string | null
  /** 结课日期 YYYY-MM-DD，空表示长期 */
  end_date: string | null
  tasks: {
    id: string
    title: string
    type: string | null
    subjects: { id: string; name: string; color: string | null } | null
  } | null
}

type AddDefaults = { weekday?: Weekday; startTime?: string }

/** 课表按上午 / 下午两段展示，不再按开始时间逐行铺开，避免过高过宽 */
const HALVES = [
  { key: 'am', label: '上午', hint: '12:00 前', defaultTime: '09:00' },
  { key: 'pm', label: '下午', hint: '12:00 起', defaultTime: '14:00' },
] as const

type HalfKey = (typeof HALVES)[number]['key']

/** 按开始时间判断属于上午还是下午 */
function halfOf(startTime: string): HalfKey {
  return Number(timeOnly(startTime).slice(0, 2)) < 12 ? 'am' : 'pm'
}

/**
 * 周总览：星期 × 上午／下午的课表。
 * 每天一列、上午下午两段，宽度自适应容器（不再横向滚动）；
 * 点击课程卡片打开详情弹窗，家长可编辑 / 删除。
 */
export function TimetableGrid() {
  const { role } = useAuth()
  const isParent = role === 'parent'

  const [rows, setRows] = useState<TimetableRow[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [detail, setDetail] = useState<TimetableRow | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ScheduleEditData | null>(null)
  const [defaults, setDefaults] = useState<AddDefaults>({})

  // 北京时间「今天」，服务端/客户端结果一致，避免水合不一致
  const today = isoDayOfWeek(todayStr())

  // 季节导航：默认落在「今天」所在的季节
  const currentSeason = useMemo(() => seasonOfDate(todayStr()), [])
  const [activeSeason, setActiveSeason] = useState<SeasonKey>(currentSeason.season)
  const [activeYear, setActiveYear] = useState<number>(currentSeason.year)

  // 可选年份：所有课程涉及的年份 + 当前年份
  const years = useMemo(() => collectScheduleYears(rows), [rows])
  const minYear = years[0] ?? currentSeason.year
  const maxYear = years[years.length - 1] ?? currentSeason.year

  const isCurrentSeason =
    activeSeason === currentSeason.season && activeYear === currentSeason.year

  // 当前选中季节的起止区间
  const seasonRange = useMemo(
    () => getSeasonRange(activeSeason, activeYear),
    [activeSeason, activeYear],
  )

  // 只展示有效期与该季节区间有重叠的课程
  const courses = useMemo(
    () => rows.filter((row) => row.tasks && scheduleOverlapsSeason(row, seasonRange)),
    [rows, seasonRange],
  )

  // 上午 / 下午两段，每段内按天分列、列内按开始时间升序
  const halves = useMemo(
    () =>
      HALVES.map((half) => {
        const days = weekdays.map((w) => ({
          weekday: w,
          rows: courses
            .filter((row) => row.day_of_week === w.value && halfOf(row.start_time) === half.key)
            .sort((a, b) => a.start_time.localeCompare(b.start_time)),
        }))
        return { ...half, days, count: days.reduce((sum, d) => sum + d.rows.length, 0) }
      }),
    [courses],
  )

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const data = await fetchSchedulesWithTasks()
      setRows(data as unknown as TimetableRow[])
    } catch (err) {
      console.error('[TimetableGrid] 刷新课表失败:', err)
      setError('刷新课表失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }

  // 首次进入在客户端拉取，避免服务端网络异常时误显示为空
  useEffect(() => {
    void load()
  }, [])

  const openAdd = (weekday?: Weekday, startTime?: string) => {
    setEditing(null)
    setDefaults({ weekday, startTime })
    setDialogOpen(true)
  }

  const openEdit = (row: TimetableRow) => {
    const task = row.tasks
    if (!task) return
    setDetail(null)
    setEditing({
      scheduleId: row.id,
      taskId: task.id,
      initialWeekdays: [row.day_of_week as Weekday],
      startTime: timeOnly(row.start_time),
      durationMinutes: row.duration_minutes,
      location: row.location,
      startDate: row.start_date,
      endDate: row.end_date,
      subjectId: task.subjects?.id ?? row.subject_id ?? undefined,
      taskTitle: task.title,
      taskType: task.type === 'online' ? 'online' : 'offline',
    })
    setDefaults({})
    setDialogOpen(true)
  }

  const handleDelete = async (row: TimetableRow) => {
    const title = row.tasks?.title ?? '这节课'
    if (deletingId) return
    if (!window.confirm(`确定删除「${title}」吗？`)) return
    setDeletingId(row.id)
    setError('')
    try {
      await deleteSchedule(row.id)
      setDetail(null)
      await load()
    } catch (err) {
      console.error('[TimetableGrid] 删除课程失败:', err)
      setError('删除课程失败，请稍后重试')
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <>
      <PageHeader
        title="周课表"
        subtitle={
          courses.length > 0
            ? `${seasonRange.label} · 共 ${courses.length} 节课 · 点击卡片查看详情`
            : rows.length > 0
              ? `${seasonRange.label} · 这个季节没有排课，切换其他季节看看`
              : '暂无课程'
        }
        action={
          <Button onClick={() => openAdd()} disabled={loading}>
            <Plus aria-hidden="true" />
            新增课程
          </Button>
        }
      />

      {/* 季节导航：按开课 / 结课时间把课表分到春夏秋冬，切换查看对应区间 */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 px-2 md:px-5">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon-sm"
            onClick={() => setActiveYear((y) => Math.max(minYear, y - 1))}
            disabled={activeYear <= minYear}
            aria-label="上一年"
          >
            ‹
          </Button>
          <span className="min-w-[3.5rem] text-center text-sm font-semibold">{activeYear} 年</span>
          <Button
            variant="outline"
            size="icon-sm"
            onClick={() => setActiveYear((y) => Math.min(maxYear, y + 1))}
            disabled={activeYear >= maxYear}
            aria-label="下一年"
          >
            ›
          </Button>
        </div>

        <div className="flex items-center gap-1 rounded-xl bg-muted/50 p-1">
          {SEASONS.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => setActiveSeason(s.key)}
              className={cn(
                'rounded-lg px-3 py-1 text-sm font-medium transition-colors',
                activeSeason === s.key
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:bg-background hover:text-foreground',
              )}
            >
              {s.label}
            </button>
          ))}
        </div>

        <span className="text-xs text-muted-foreground">
          {seasonRange.start} ~ {seasonRange.end}
          {!isCurrentSeason && (
            <button
              type="button"
              onClick={() => {
                setActiveSeason(currentSeason.season)
                setActiveYear(currentSeason.year)
              }}
              className="ml-2 rounded-md border border-border px-2 py-0.5 hover:bg-muted"
            >
              回到当前季节
            </button>
          )}
        </span>
      </div>

      <div className="px-2 pb-8 md:px-5">
        {error && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="shrink-0 rounded-lg border border-destructive/30 px-3 py-1 text-xs font-medium transition-colors hover:bg-destructive/10"
            >
              重试
            </button>
          </div>
        )}

        {loading && courses.length === 0 ? (
          <p className="flex items-center justify-center gap-2 rounded-2xl border border-dashed py-16 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            正在加载课表…
          </p>
        ) : courses.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed py-16 text-center">
            <CalendarDays className="size-10 text-muted-foreground/60" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">
              {rows.length > 0
                ? `${seasonRange.label} 没有排课，切换上方季节或年份看看`
                : '还没有排课程，点击右上角「新增课程」开始安排吧'}
            </p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-card">
            {/* 星期表头：7 列等宽，宽度自适应容器，不需要横向滚动 */}
            <div className="grid grid-cols-7 border-b">
              {weekdays.map((w) => (
                <div
                  key={w.value}
                  className={cn(
                    'border-r px-1 py-2 text-center text-xs font-medium last:border-r-0',
                    w.value === today && isCurrentSeason
                      ? 'bg-primary/10 font-bold text-foreground'
                      : 'text-muted-foreground',
                  )}
                >
                  <span className="sm:hidden">{w.short}</span>
                  <span className="hidden sm:inline">{w.label}</span>
                  {w.value === today && isCurrentSeason && (
                    <span className="mx-auto mt-1 block h-0.5 w-4 rounded-full bg-primary" />
                  )}
                </div>
              ))}
            </div>

            {halves.map((half) => (
              <div key={half.key} className="border-b last:border-b-0">
                {/* 上午 / 下午 分段标题 */}
                <div className="flex items-baseline gap-2 bg-muted/40 px-3 py-1.5">
                  <span className="text-xs font-bold">{half.label}</span>
                  <span className="text-[11px] text-muted-foreground">{half.hint}</span>
                  <span className="ml-auto text-[11px] text-muted-foreground">
                    {half.count} 节
                  </span>
                </div>
                <div className="grid grid-cols-7">
                  {half.days.map((col) => (
                    <div
                      key={col.weekday.value}
                      className={cn(
                        'flex min-h-16 min-w-0 flex-col gap-1 border-r p-1 last:border-r-0',
                        col.weekday.value === today && isCurrentSeason && 'bg-primary/[0.03]',
                      )}
                    >
                      {col.rows.map((row) => (
                        <CourseCard key={row.id} row={row} onClick={() => setDetail(row)} />
                      ))}
                      <button
                        type="button"
                        onClick={() => openAdd(col.weekday.value, half.defaultTime)}
                        aria-label={`在${col.weekday.label}${half.label}新增课程`}
                        className="mt-auto flex h-6 w-full items-center justify-center rounded-md border border-dashed text-muted-foreground transition-colors hover:border-primary hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <Plus className="size-3" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {loading && courses.length > 0 && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            正在刷新…
          </p>
        )}
      </div>

      <ScheduleDetailDialog
        row={detail}
        isParent={isParent}
        deleting={deletingId !== null && deletingId === detail?.id}
        onClose={() => setDetail(null)}
        onEdit={openEdit}
        onDelete={handleDelete}
      />

      <AddScheduleDialog
        open={dialogOpen}
        onOpenChange={(next) => {
          setDialogOpen(next)
          if (!next) {
            setEditing(null)
            setDefaults({})
          }
        }}
        onAddedOrEdited={load}
        editing={editing}
        defaultWeekday={defaults.weekday}
        defaultStartTime={defaults.startTime}
      />
    </>
  )
}

/** 课程卡片：时间、课程名、地点，尽量紧凑以压缩课表高度 */
function CourseCard({ row, onClick }: { row: TimetableRow; onClick: () => void }) {
  const task = row.tasks
  if (!task) return null
  const subject = task.subjects
  const tint = subject?.color ? mapColorToTint(subject.color) : fallbackTint(task.title)
  const start = timeOnly(row.start_time)
  const end = addMinutes(start, row.duration_minutes)

  return (
    <button
      type="button"
      onClick={onClick}
      title={`${task.title} ${start}-${end}`}
      aria-label={`查看课程详情：${task.title}`}
      className={cn(
        'w-full min-w-0 rounded-md px-1.5 py-1 text-left transition-shadow hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        tint,
      )}
    >
      <p className="text-[10px] leading-tight font-bold text-slate-700">
        <span className="sm:hidden">{start}</span>
        <span className="hidden whitespace-nowrap sm:inline">
          {start}-{end}
        </span>
      </p>
      <p className="mt-0.5 text-xs leading-tight font-semibold break-words text-slate-900">
        {task.title}
      </p>
      {row.location && (
        <p className="mt-0.5 text-[10px] leading-tight break-words text-slate-500">
          {row.location}
        </p>
      )}
    </button>
  )
}

const FALLBACK_TINTS = [
  'bg-sky-100',
  'bg-emerald-100',
  'bg-orange-100',
  'bg-violet-100',
  'bg-amber-100',
  'bg-rose-100',
]

/** 无学科颜色时，按课程名稳定分配浅色背景 */
function fallbackTint(name: string) {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  return FALLBACK_TINTS[hash % FALLBACK_TINTS.length]
}

/** 课程详情弹窗：家长可见编辑 / 删除 */
function ScheduleDetailDialog({
  row,
  isParent,
  deleting,
  onClose,
  onEdit,
  onDelete,
}: {
  row: TimetableRow | null
  isParent: boolean
  deleting: boolean
  onClose: () => void
  onEdit: (row: TimetableRow) => void
  onDelete: (row: TimetableRow) => void
}) {
  const task = row?.tasks ?? null
  const subject = task?.subjects ?? null
  const start = row ? timeOnly(row.start_time) : ''
  const end = row ? addMinutes(start, row.duration_minutes) : ''
  const weekdayLabel = row ? (weekdays.find((w) => w.value === row.day_of_week)?.label ?? '') : ''

  return (
    <Dialog open={row !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-sm">
        {row && task && (
          <>
            <DialogHeader>
              <DialogTitle>{task.title}</DialogTitle>
              <DialogDescription>
                {weekdayLabel} {start}–{end}
              </DialogDescription>
            </DialogHeader>

            <dl className="flex flex-col gap-2">
              <DetailRow label="学科" value={subject?.name ?? '未关联学科'} />
              <DetailRow label="上课地点" value={row.location || '未填写'} />
              <DetailRow label="用时" value={`${row.duration_minutes} 分钟`} />
              <DetailRow label="上课时间" value={`${weekdayLabel} ${start}–${end}`} />
              <DetailRow
                label="有效期"
                value={`${row.start_date ?? '未设置'} 至 ${row.end_date || '长期'}`}
              />
              <DetailRow label="课程类型" value={task.type === 'online' ? '线上' : '线下'} />
            </dl>

            {isParent && (
              <DialogFooter>
                <Button variant="outline" onClick={() => onDelete(row)} disabled={deleting}>
                  {deleting ? '删除中…' : '删除'}
                </Button>
                <Button onClick={() => onEdit(row)} disabled={deleting}>
                  编辑
                </Button>
              </DialogFooter>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium break-words">{value}</dd>
    </div>
  )
}
