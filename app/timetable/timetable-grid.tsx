'use client'

import { useEffect, useMemo, useState } from 'react'
import { CalendarDays, Clock, Loader2, Plus } from 'lucide-react'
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
  tasks: {
    id: string
    title: string
    type: string | null
    subjects: { id: string; name: string; color: string | null } | null
  } | null
}

type AddDefaults = { weekday?: Weekday; startTime?: string }

/** 左侧时间列 w-16 + 7 个星期列，整体最小宽度保证手机端可横向滑动 */
const GRID_TEMPLATE = '4rem repeat(7, minmax(6.5rem, 1fr))'

/**
 * 周总览：星期 × 开始时间的交叉表格。
 * 外层 overflow-x-auto 支持手机横向滑动，左侧时间列固定（sticky）；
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

  const courses = useMemo(() => rows.filter((row) => row.tasks), [rows])

  // 行：按实际课表开始时间去重后升序
  const timeSlots = useMemo(
    () => Array.from(new Set(courses.map((row) => timeOnly(row.start_time)))).sort(),
    [courses],
  )

  // 手机端：每天一列，列内按开始时间升序
  const mobileColumns = useMemo(
    () =>
      weekdays.map((w) => ({
        weekday: w,
        rows: courses
          .filter((row) => row.day_of_week === w.value)
          .sort((a, b) => a.start_time.localeCompare(b.start_time)),
      })),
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
        subtitle={courses.length > 0 ? `共 ${courses.length} 节课 · 点击卡片查看详情` : '暂无课程'}
        action={
          <Button onClick={() => openAdd()} disabled={loading}>
            <Plus aria-hidden="true" />
            新增课程
          </Button>
        }
      />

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
            <p className="text-sm text-muted-foreground">还没有排课程，点击右上角「新增课程」开始安排吧</p>
          </div>
        ) : (
          <>
            {/* 手机端：7 列极简，一屏看全周，不横向滚动 */}
            <div className="md:hidden">
              <div className="grid w-full grid-cols-7 gap-1">
                {weekdays.map((w) => (
                  <div key={w.value} className="flex justify-center">
                    <span
                      className={cn(
                        'flex size-7 items-center justify-center rounded-full text-xs font-medium',
                        w.value === today
                          ? 'bg-primary font-bold text-primary-foreground'
                          : 'text-muted-foreground',
                      )}
                    >
                      {w.short}
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-1 grid w-full grid-cols-7 items-start gap-1">
                {mobileColumns.map((col) => (
                  <div key={col.weekday.value} className="flex min-h-8 min-w-0 flex-col gap-1">
                    {col.rows.map((row) => (
                      <MobileCourseCard key={row.id} row={row} onClick={() => setDetail(row)} />
                    ))}
                  </div>
                ))}
              </div>
            </div>

            {/* 平板 / 电脑端：左侧时间轴 + 交叉表 */}
            <div className="hidden overflow-x-auto rounded-xl border bg-card md:block">
            <div className="min-w-[49.5rem]">
              {/* 顶部日期栏：左侧「时间」固定，右侧周一至周日 */}
              <div className="grid border-b bg-card" style={{ gridTemplateColumns: GRID_TEMPLATE }}>
                <div className="sticky left-0 z-20 flex w-16 items-center border-r bg-card px-2 py-2.5 text-xs font-medium text-muted-foreground">
                  时间
                </div>
                {weekdays.map((w) => (
                  <div
                    key={w.value}
                    className={cn(
                      'border-r px-2 py-2.5 text-center text-xs font-medium last:border-r-0',
                      w.value === today ? 'bg-primary/5 text-primary' : 'text-muted-foreground',
                    )}
                  >
                    {w.label}
                    {w.value === today && <span className="ml-1 font-bold">· 今天</span>}
                  </div>
                ))}
              </div>

              {/* 主体交叉表 */}
              {timeSlots.map((slot) => (
                <div
                  key={slot}
                  className="grid border-b last:border-b-0"
                  style={{ gridTemplateColumns: GRID_TEMPLATE }}
                >
                  <div className="sticky left-0 z-10 flex w-16 items-start border-r bg-card px-2 py-2 text-xs font-medium whitespace-nowrap">
                    {slot}
                  </div>
                  {weekdays.map((w) => {
                    const cellRows = courses.filter(
                      (row) => row.day_of_week === w.value && timeOnly(row.start_time) === slot,
                    )
                    return (
                      <div
                        key={w.value}
                        className={cn(
                          'min-h-16 border-r p-1.5 last:border-r-0',
                          w.value === today && 'bg-primary/[0.03]',
                        )}
                      >
                        <div className="flex flex-col gap-1.5">
                          {cellRows.map((row) => (
                            <CourseCard key={row.id} row={row} onClick={() => setDetail(row)} />
                          ))}
                          <button
                            type="button"
                            onClick={() => openAdd(w.value, slot)}
                            aria-label={`在${w.label} ${slot}新增课程`}
                            className="flex h-7 w-full items-center justify-center rounded-lg border border-dashed text-muted-foreground transition-colors hover:border-primary hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                          >
                            <Plus className="size-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}
              </div>
            </div>
          </>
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

/** 课程卡片：时间段（最醒目）、课程名（黑色）、地点（灰色）、用时 */
function CourseCard({ row, onClick }: { row: TimetableRow; onClick: () => void }) {
  const task = row.tasks
  if (!task) return null
  const subject = task.subjects
  const tint = subject?.color ? mapColorToTint(subject.color) : 'bg-orange-50'
  const start = timeOnly(row.start_time)
  const end = addMinutes(start, row.duration_minutes)

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`查看课程详情：${task.title}`}
      className={cn(
        'w-full rounded-lg px-2 py-1.5 text-left transition-shadow hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        tint,
      )}
    >
      <p className="flex items-center gap-1 text-xs font-bold whitespace-nowrap text-slate-700">
        <Clock className="size-3 shrink-0" aria-hidden="true" />
        {start} - {end}
      </p>
      <p className="mt-0.5 text-sm leading-tight font-semibold break-words text-slate-900">{task.title}</p>
      {row.location && <p className="mt-0.5 text-[11px] break-words text-slate-500">{row.location}</p>}
      <p className="mt-0.5 text-[11px] text-slate-500">{row.duration_minutes} 分钟</p>
    </button>
  )
}

/** 手机端压缩卡片：只显示时间 + 课程名前 4 字，点击看完整详情 */
function MobileCourseCard({ row, onClick }: { row: TimetableRow; onClick: () => void }) {
  const task = row.tasks
  if (!task) return null
  const tint = task.subjects?.color ? mapColorToTint(task.subjects.color) : fallbackTint(task.title)

  return (
    <button
      type="button"
      onClick={onClick}
      title={task.title}
      aria-label={`查看课程详情：${task.title}`}
      className={cn(
        'w-full min-w-0 rounded-md p-1 text-left transition-shadow hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        tint,
      )}
    >
      <span className="block text-[10px] leading-tight font-bold text-slate-700">
        {timeOnly(row.start_time)}
      </span>
      <span className="mt-0.5 block truncate text-xs leading-tight font-semibold text-slate-900">
        {shortCourseName(task.title)}
      </span>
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

function shortCourseName(name: string) {
  const text = name.trim()
  return text.length > 4 ? `${text.slice(0, 4)}…` : text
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
