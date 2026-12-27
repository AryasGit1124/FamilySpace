import { requireSupabase } from '@/lib/supabase'
import { resolveFamilyId, type UserRole } from '@/lib/family'
import type { BillCategory, BillDWD, BillRule } from '@/types/bill'
import { categoryIdOr, categoryOrFilter, monthBounds } from './bill-stats'
import { isoDayOfWeek, shiftDate, streakEndingAt, todayStr } from '@/lib/dates'
import { nextMasteryState } from '@/lib/knowledge-logic'
import { resolveTaskName } from '@/lib/task-names'
import { baseStarsForCheckin, STREAK_BONUS_STARS } from '@/lib/star-rules'
import { type BillSource, type OdsBill, type StatBill } from '@/lib/bills'
import type { Weekday } from '@/lib/mock-data'
import type { ScheduleRow } from '@/lib/supabase-adapter'

/**
 * 给查询加上 family_id 过滤；还没有家庭（未登录 / 刚进登录页）时不加过滤。
 */
export function scoped<T>(query: T, familyId: string | null): T {
  if (!familyId) return query
  return (query as unknown as { eq: (column: string, value: string) => T }).eq('family_id', familyId)
}

/** 写入时带上 family_id；没有家庭时省略该字段 */
export function familyPatch(familyId: string | null) {
  return familyId ? { family_id: familyId } : {}
}

// ──────────────────────────────────────────────────────────────────────────────
// subjects
// ──────────────────────────────────────────────────────────────────────────────

export async function fetchSubjects() {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('subjects').select('id, name, show_in_tab, color, sort_order'),
    familyId,
  ).order('sort_order', { ascending: true, nullsFirst: false })
  if (error) throw error
  return data ?? []
}

export async function insertSubject(name: string) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await supabase
    .from('subjects')
    .insert({ name, ...familyPatch(familyId) })
    .select('id, name, show_in_tab, color, sort_order')
    .single()
  if (error) throw error
  return data
}

export async function updateSubjectShowInTab(id: string, show: boolean) {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('subjects').update({ show_in_tab: show }).eq('id', id)
  if (error) throw error
}

export async function updateSubject(id: string, name: string) {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('subjects')
    .update({ name })
    .eq('id', id)
    .select('id, name, show_in_tab, color, sort_order')
    .single()
  if (error) throw error
  return data
}

export async function deleteSubject(id: string) {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('subjects').delete().eq('id', id)
  if (error) throw error
}

/** 统计某学科下的任务数 —— 删除学科前用于在确认弹窗里展示级联影响范围 */
export async function countTasksBySubject(subjectId: string) {
  const supabase = await requireSupabase()
  const { count, error } = await supabase
    .from('tasks')
    .select('id', { count: 'exact', head: true })
    .eq('subject_id', subjectId)
  if (error) throw error
  return count ?? 0
}

// ──────────────────────────────────────────────────────────────────────────────
// tasks（带 subjects 级联 —— 用于模板选择器和课表选择器）
// ──────────────────────────────────────────────────────────────────────────────

export async function fetchTasksWithSubjects() {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('tasks').select(
      `
        id, subject_id, title, type, description, format,
        subjects ( id, name, color, sort_order )
      `.trim(),
    ),
    familyId,
  ).order('created_at', { ascending: true })
  if (error) throw error
  return data ?? []
}

export async function insertTask(params: {
  subject_id: string
  title: string
  type: 'online' | 'offline'
  format?: 'teacher' | 'self'
  description?: string
}) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await supabase
    .from('tasks')
    .insert({
      subject_id: params.subject_id,
      title: params.title,
      type: params.type,
      format: params.format ?? 'self',
      description: params.description ?? null,
      ...familyPatch(familyId),
    })
    .select('id')
    .single()
  if (error) throw error
  return data
}

export async function updateTask(
  id: string,
  params: {
    subject_id?: string
    title?: string
    type?: 'online' | 'offline'
    format?: 'teacher' | 'self'
    description?: string | null
  },
) {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('tasks')
    .update({
      subject_id: params.subject_id,
      title: params.title,
      type: params.type,
      format: params.format,
      description: params.description,
    })
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteTask(id: string) {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('tasks').delete().eq('id', id)
  if (error) throw error
}

/** 按学科名取学科 id（用于学科子模块返回学科主页） */
export async function fetchSubjectIdByName(name: string): Promise<string | null> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(supabase.from('subjects').select('id'), familyId)
    .eq('name', name)
    .limit(1)
    .maybeSingle()
  if (error) throw error
  return (data?.id as string | undefined) ?? null
}

/** 数学「加减法」任务：读取 id 与 game_config（难度配置） */
export async function fetchAddSubtractTask(): Promise<{
  id: string
  gameConfig: unknown
} | null> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(supabase.from('tasks').select('id, game_config'), familyId)
    .eq('title', '加减法')
    .eq('type', 'online')
    .limit(1)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return { id: data.id as string, gameConfig: data.game_config }
}

/** 更新任务的 game_config（如加减法难度 { maxNumber: 10 }） */
export async function updateTaskGameConfig(taskId: string, gameConfig: Record<string, unknown>) {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('tasks').update({ game_config: gameConfig }).eq('id', taskId)
  if (error) throw error
}

/** 学科子模块任务幂等补建：已存在同名线上任务则直接返回，否则插入（带模块入口路由） */
export async function ensureModuleTask(params: { subject_id: string; title: string; game_route: string }) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  // 不 limit：并发访问学科页可能出现两条并发插入，这里查全量并顺手清理多余记录
  const { data: existing, error: findError } = await scoped(
    supabase.from('tasks').select('id, created_at'),
    familyId,
  )
    .eq('subject_id', params.subject_id)
    .eq('type', 'online')
    .eq('title', params.title)
    .order('created_at', { ascending: true })
  if (findError) throw findError
  if (existing && existing.length > 0) {
    // 保留最早一条，删掉并发产生的重复记录（自愈）
    for (const dup of existing.slice(1)) {
      await supabase.from('tasks').delete().eq('id', dup.id)
    }
    return existing[0]
  }

  const { data, error } = await supabase
    .from('tasks')
    .insert({
      subject_id: params.subject_id,
      title: params.title,
      type: 'online',
      format: 'self',
      game_route: params.game_route,
      ...familyPatch(familyId),
    })
    .select('id')
    .single()
  if (error) throw error
  return data
}

/** 按学科名 + 模块标题拿到模块任务 id（不存在时幂等补建），用于模块内小游戏打卡 */
export async function ensureModuleTaskIdBySubjectName(params: {
  subjectName: string
  title: string
  gameRoute: string
}): Promise<string | null> {
  const supabase = await requireSupabase()
  const { data: subject, error } = await supabase
    .from('subjects')
    .select('id')
    .eq('name', params.subjectName)
    .limit(1)
    .maybeSingle()
  if (error) throw error
  if (!subject?.id) return null

  const task = await ensureModuleTask({
    subject_id: subject.id as string,
    title: params.title,
    game_route: params.gameRoute,
  })
  return (task?.id as string | undefined) ?? null
}

/**
 * 插入一条 AI 生成的小游戏任务（type=online、format=self）
 * game_content 存整份游戏 JSON，前端在 /games/play 按 task_id 读取
 */
export async function insertGameTask(params: {
  subject_id: string
  title: string
  game_route: string
  game_content: unknown
}) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await supabase
    .from('tasks')
    .insert({
      subject_id: params.subject_id,
      title: params.title,
      type: 'online',
      format: 'self',
      game_route: params.game_route,
      game_content: params.game_content,
      ...familyPatch(familyId),
    })
    .select('id, title')
    .single()
  if (error) throw error
  return data
}

/** 按 id 查单个学科 —— 学科页头部展示用 */
export async function fetchSubjectById(id: string) {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('subjects')
    .select('id, name, show_in_tab, color, sort_order')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  return data
}

/** 学科页列表：该学科下所有线上任务（含 AI 生成的小游戏） */
export async function fetchOnlineTasksBySubject(subjectId: string) {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('tasks')
    .select('id, title, game_route, created_at')
    .eq('subject_id', subjectId)
    .eq('type', 'online')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data ?? []
}

/** 游戏播放页：按 id 读取任务及其 game_content */
export async function fetchGameTaskById(id: string) {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('tasks')
    .select('id, title, subject_id, type, game_route, game_content')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  return data
}

/** 星星总数：star_ledger 全表 amount 求和（表不存在时返回 0） */
export async function fetchStarTotal(): Promise<number> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(supabase.from('star_ledger').select('amount'), familyId)
  if (error) {
    console.warn('[Stars] 读取 star_ledger 失败:', error.message)
    return 0
  }
  return (data ?? []).reduce((sum, row) => sum + (typeof row.amount === 'number' ? row.amount : 0), 0)
}

/** 累计获得的星星总数：只统计 star_ledger 中正数金额（兑换扣减不计入） */
export async function fetchTotalEarnedStars(): Promise<number> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(supabase.from('star_ledger').select('amount'), familyId)
  if (error) {
    console.warn('[Stars] 读取 star_ledger 失败:', error.message)
    return 0
  }
  return (data ?? []).reduce(
    (sum, row) => sum + (typeof row.amount === 'number' && row.amount > 0 ? row.amount : 0),
    0,
  )
}

/** 写入一条星星奖励并广播 stars-changed 事件（StarBadge 实时刷新） */
export async function insertStar(amount: number, reason = '完成打卡', taskName?: string | null) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { error } = await supabase
    .from('star_ledger')
    .insert({ amount, reason, task_name: taskName ?? null, ...familyPatch(familyId) })
  if (error) {
    console.warn('[Stars] 写入 star_ledger 失败:', error.message)
    return
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('stars-changed'))
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// rewards_store（星星商城）
// ──────────────────────────────────────────────────────────────────────────────

export type RewardItem = {
  id: string
  icon: string | null
  title: string
  cost_stars: number
  stock: number
}

/** 商城奖励列表：只取还有库存的（stock > 0）；表未建时降级为空数组 */
export async function fetchRewards(): Promise<RewardItem[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('rewards_store').select('id, icon, title, cost_stars, stock'),
    familyId,
  )
    .gt('stock', 0)
    .order('created_at', { ascending: true })
  if (error) {
    console.warn('[Store] 读取 rewards_store 失败:', error.message)
    return []
  }
  return (data ?? []) as RewardItem[]
}

/** 家长端：全部奖励（含已售罄库存 0 的） */
export async function fetchAllRewards(): Promise<RewardItem[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('rewards_store').select('id, icon, title, cost_stars, stock'),
    familyId,
  ).order('created_at', { ascending: true })
  if (error) {
    console.warn('[StoreConfig] 读取 rewards_store 失败:', error.message)
    return []
  }
  return (data ?? []) as RewardItem[]
}

/** 新增一条商城奖励 */
export async function insertReward(params: {
  icon: string
  title: string
  cost_stars: number
  stock: number
}) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await supabase
    .from('rewards_store')
    .insert({ ...params, ...familyPatch(familyId) })
    .select('id')
    .single()
  if (error) throw error
  return data
}

/** 删除一条商城奖励 */
export async function deleteReward(id: string) {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('rewards_store').delete().eq('id', id)
  if (error) throw error
}

/** 修改一条商城奖励（名称、图标、星星数、库存） */
export async function updateReward(
  id: string,
  params: { icon: string; title: string; cost_stars: number; stock: number },
) {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('rewards_store')
    .update(params)
    .eq('id', id)
    .select('id')
    .single()
  if (error) throw error
  return data
}

export type StarLedgerEntry = {
  id: string
  amount: number
  reason: string
  task_name: string | null
  created_at: string
}

/** 家长端：最近的星星消耗记录（amount < 0 即兑换记录），按时间倒序 */
export async function fetchRedemptionRecords(limit = 20): Promise<StarLedgerEntry[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('star_ledger').select('id, amount, reason, task_name, created_at'),
    familyId,
  )
    .lt('amount', 0)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) {
    console.warn('[StoreConfig] 读取兑换记录失败:', error.message)
    return []
  }
  return (data ?? []) as StarLedgerEntry[]
}

/** 星星流水：最近 N 条记录（含获得与消耗），按时间倒序 */
export async function fetchStarLedger(limit = 50): Promise<StarLedgerEntry[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []
  const { data, error } = await scoped(
    supabase.from('star_ledger').select('id, amount, reason, task_name, created_at'),
    familyId,
  )
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) {
    console.warn('[Stats] 读取星星流水失败:', error.message)
    return []
  }
  return (data ?? []) as StarLedgerEntry[]
}

export type ExchangeRequest = {
  id: string
  reward_id: string | null
  reward_title: string
  cost_stars: number
  status: 'pending' | 'approved' | 'rejected'
  created_at: string
}

/**
 * 孩子提交兑换申请：只写入 exchange_requests（status = pending），
 * 不扣星星、不减库存；等家长确认后再由家长端发放。
 */
export async function requestExchange(reward: RewardItem) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { error } = await supabase.from('exchange_requests').insert({
    reward_id: reward.id,
    reward_title: reward.title,
    cost_stars: reward.cost_stars,
    status: 'pending',
    ...familyPatch(familyId),
  })
  if (error) throw error
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('exchange-requests-changed'))
  }
}

/** 待审核的兑换申请：孩子端展示进度用；表未建时降级为空数组 */
export async function fetchPendingExchangeRequests(): Promise<ExchangeRequest[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase
      .from('exchange_requests')
      .select('id, reward_id, reward_title, cost_stars, status, created_at'),
    familyId,
  )
    .eq('status', 'pending')
    .order('created_at', { ascending: false })
  if (error) {
    console.warn('[Store] 读取 exchange_requests 失败（可能还没执行建表 SQL）:', error.message)
    return []
  }
  return (data ?? []) as ExchangeRequest[]
}

/** 家长同意兑换：校验余额 → 扣星流水 → 库存 -1 → 标记 approved */
export async function approveExchangeRequest(request: ExchangeRequest): Promise<void> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()

  const balance = await fetchStarTotal()
  if (balance < request.cost_stars) {
    throw new Error(`星星余额不足（当前 ${balance} 颗，需要 ${request.cost_stars} 颗）`)
  }

  // 先抢占这条申请（pending → approved），避免连点导致重复扣星
  const { data: claimed, error: claimError } = await supabase
    .from('exchange_requests')
    .update({ status: 'approved' })
    .eq('id', request.id)
    .eq('family_id', familyId)
    .eq('status', 'pending')
    .select('id')
  if (claimError) throw claimError
  if (!claimed || claimed.length === 0) throw new Error('这条申请已被处理，请刷新后再看')

  const { error: ledgerError } = await supabase.from('star_ledger').insert({
    amount: -request.cost_stars,
    reason: `兑换: ${request.reward_title}`,
    task_name: request.reward_title,
    ...familyPatch(familyId),
  })
  if (ledgerError) {
    // 记账失败：把申请退回待审核，避免出现“已同意但没扣星”
    await supabase.from('exchange_requests').update({ status: 'pending' }).eq('id', request.id)
    throw ledgerError
  }

  // 库存 -1（奖励可能已被家长删除，删了就不动库存）
  if (request.reward_id) {
    const { data: reward } = await supabase
      .from('rewards_store')
      .select('stock')
      .eq('id', request.reward_id)
      .maybeSingle()
    if (reward && typeof reward.stock === 'number') {
      const { error: stockError } = await supabase
        .from('rewards_store')
        .update({ stock: Math.max(0, reward.stock - 1) })
        .eq('id', request.reward_id)
      if (stockError) console.warn('[Exchange] 库存更新失败:', stockError.message)
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('stars-changed'))
  }
}

/** 家长拒绝兑换：只改状态，不扣星星、不动库存 */
export async function rejectExchangeRequest(requestId: string): Promise<void> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { error } = await supabase
    .from('exchange_requests')
    .update({ status: 'rejected' })
    .eq('id', requestId)
    .eq('family_id', familyId)
    .eq('status', 'pending')
  if (error) throw error
}

// ──────────────────────────────────────────────────────────────────────────────
// 家庭账单（bill_ods：真实物理列 + raw_data 原始 JSON）
// family_bills / bill_raw_data 已废弃，导入直接映射到 bill_ods
// ──────────────────────────────────────────────────────────────────────────────

export type OdsBillRow = {
  id: string
  source: string
  batch_id: string | null
  category_id: string | null
  trade_time: string | null
  trade_type: string | null
  counterparty: string | null
  account: string | null
  commodity: string | null
  direction: string | null
  amount: number | null
  pay_method: string | null
  status: string | null
  trade_no: string | null
  merchant_no: string | null
  remark: string | null
  raw_data: Record<string, string> | null
  creator_id: string | null
  creator_name: string | null
  created_at: string
}

export type OdsBatch = {
  batchId: string
  source: string
  count: number
  createdAt: string
  /** 导入时的原始文件名（老数据可能为空） */
  fileName: string
}

/** 导入时每批写入的行数 */
const ODS_BILL_BATCH_SIZE = 100

/** 当前登录用户 → 登记人（id + 名字）；取不到名字时用「家庭成员」 */
async function resolveCreator(): Promise<{ id: string | null; name: string }> {
  const supabase = await requireSupabase()
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return { id: null, name: '家庭成员' }
    const { data } = await supabase
      .from('profiles')
      .select('display_name')
      .eq('id', user.id)
      .maybeSingle()
    const name = ((data?.display_name as string | null) ?? '').trim()
    return { id: user.id, name: name || '家庭成员' }
  } catch {
    return { id: null, name: '家庭成员' }
  }
}

/** 账单入库：按物理列写入，raw_data 保留整行原始 JSON；每 100 条一批 */
export async function insertOdsBills(params: {
  source: BillSource
  batchId: string
  /** 用户选择的原始文件名，同一批次每条记录都写入同样值 */
  fileName: string
  /** 账单文件里的归属人（微信昵称 / 支付宝账号），优先作为登记人 */
  ownerName?: string | null
  rows: OdsBill[]
  onProgress?: (saved: number, total: number) => void
}): Promise<number> {
  const { source, batchId, fileName, ownerName, rows, onProgress } = params
  if (rows.length === 0) return 0
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) throw new Error('没有找到当前家庭，请重新登录后再导入')
  const creator = await resolveCreator()
  // 登记人 = 登录名 + 账单文件里的名字（如「爸爸·张伟」），便于区分谁导入的哪份账单
  const ownerLabel = ownerName?.trim().slice(0, 24) ?? ''
  const creatorName = ownerLabel ? `${creator.name}·${ownerLabel}` : creator.name

  // 同一份账单里重复出现的行只保留最后一条；没交易单号的行无法判定重复，全部保留
  const byTradeNo = new Map<string, OdsBill>()
  const withoutTradeNo: OdsBill[] = []
  for (const row of rows) {
    const tradeNo = row.tradeNo?.trim() ?? ''
    if (tradeNo) byTradeNo.set(tradeNo, row)
    else withoutTradeNo.push(row)
  }
  const uniqueRows = [...byTradeNo.values(), ...withoutTradeNo]

  let saved = 0
  for (let start = 0; start < uniqueRows.length; start += ODS_BILL_BATCH_SIZE) {
    const batch = uniqueRows.slice(start, start + ODS_BILL_BATCH_SIZE).map((row) => ({
      family_id: familyId,
      source,
      batch_id: batchId,
      file_name: fileName,
      trade_time: row.tradeTime,
      trade_type: row.tradeType,
      counterparty: row.counterparty,
      account: row.account,
      commodity: row.commodity,
      direction: row.direction,
      amount: row.amount,
      pay_method: row.payMethod,
      status: row.status,
      // 空串会与唯一索引冲突，统一存 NULL
      trade_no: row.tradeNo?.trim() || null,
      merchant_no: row.merchantNo,
      remark: row.remark,
      raw_data: row.rawData,
      category_id: row.categoryId ?? null,
      creator_id: creator.id,
      creator_name: creatorName,
    }))
    // 同一条交易（family_id + trade_no）已存在时覆盖旧记录，避免重复导入翻倍
    const { error } = await supabase
      .from('bill_ods')
      .upsert(batch, { onConflict: 'family_id,trade_no' })
    if (error) throw error
    saved += batch.length
    onProgress?.(saved, uniqueRows.length)
  }
  return saved
}

/** 触发后台清洗：把 bill_ods 一个批次的原始数据清洗进 bill_dwd */
export async function processBillBatch(batchId: string): Promise<void> {
  const supabase = await requireSupabase()
  const { error } = await supabase.rpc('process_bill_batch', { p_batch_id: batchId })
  if (error) throw error
}

/** 手动记账：直接写入 bill_dwd（entry_source=manual，无需清洗） */
export async function insertManualDwdBill(params: {
  direction: 'income' | 'expense'
  amount: number
  commodity: string | null
  categoryId: string | null
  /** 北京时间「YYYY-MM-DDTHH:mm」或带秒 */
  tradeTime: string
}): Promise<void> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) throw new Error('没有找到当前家庭，请重新登录后再记账')
  const creator = await resolveCreator()

  // 二级分类同时写入一级 category_id，和规则分类保持同一套语义
  let parentId: string | null = null
  if (params.categoryId) {
    const { data, error } = await supabase
      .from('bill_categories')
      .select('parent_id')
      .eq('id', params.categoryId)
      .maybeSingle()
    if (error) throw error
    parentId = (data?.parent_id as string | null) ?? null
  }

  const tradeTime =
    params.tradeTime.length === 16 ? `${params.tradeTime}:00` : params.tradeTime

  const { error } = await supabase.from('bill_dwd').insert({
    family_id: familyId,
    entry_source: 'manual',
    source: 'manual',
    trade_time: tradeTime,
    trade_type: '手工记账',
    counterparty: null,
    commodity: params.commodity,
    direction: params.direction === 'income' ? '收入' : '支出',
    original_amount: params.amount,
    refund_amount: 0,
    net_amount: params.amount,
    transaction_nature: params.direction,
    category_id: parentId ?? params.categoryId,
    subcategory_id: parentId ? params.categoryId : null,
    category_source: params.categoryId ? 'manual' : 'uncategorized',
    creator_id: creator.id,
    creator_name: creator.name,
    needs_review: false,
  })
  if (error) throw error
}

/** 手工记账防重：同家庭、同金额、同分类，且交易时间在同一个自然日（北京时间） */
export async function findSimilarManualBill(params: {
  amount: number
  categoryId: string | null
  /** YYYY-MM-DD（北京时间自然日） */
  day: string
}): Promise<boolean> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return false

  let query = supabase
    .from('bill_dwd')
    .select('id')
    .eq('family_id', familyId)
    .gte('trade_time', `${params.day}T00:00:00`)
    .lte('trade_time', `${params.day}T23:59:59.999`)
  // 金额列已改为 net_amount / original_amount，两者任一相等都算重复
  query = query.or(`net_amount.eq.${params.amount},original_amount.eq.${params.amount}`)
  query = params.categoryId
    ? query.eq('category_id', params.categoryId)
    : query.is('category_id', null)

  const { data, error } = await query.limit(1)
  if (error) throw error
  return (data ?? []).length > 0
}

/** 最近若干次导入批次（同一 batch_id 聚合成一条，按时间倒序） */
export async function fetchOdsBatches(limit = 30): Promise<OdsBatch[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const map = new Map<string, OdsBatch>()
  // PostgREST 默认单次最多 1000 行，这里按页扫描直到攒够所需批次；
  // 不能用「只取最新 5000 行」，否则一个超大批次会把更早的导入记录全部挤出去。
  const PAGE_SIZE = 1000
  let offset = 0

  while (map.size < limit) {
    const { data, error } = await scoped(
      supabase.from('bill_ods').select('batch_id, source, file_name, created_at'),
      familyId,
    )
      .order('created_at', { ascending: false })
      .order('batch_id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1)

    if (error) throw error
    const rows = data ?? []
    if (rows.length === 0) break

    for (const row of rows) {
      const batchId = (row.batch_id as string | null) ?? '(无批次号)'
      const existing = map.get(batchId)
      if (existing) {
        existing.count += 1
        // 老批次可能只有部分行写了文件名，遇到非空值就补上
        if (!existing.fileName && row.file_name) existing.fileName = row.file_name as string
      } else {
        // 结果已按 created_at 倒序，首次出现即该批次的最新时间
        map.set(batchId, {
          batchId,
          source: (row.source as string) ?? '',
          count: 1,
          createdAt: (row.created_at as string) ?? '',
          fileName: (row.file_name as string | null) ?? '',
        })
      }
    }

    if (rows.length < PAGE_SIZE) break
    offset += PAGE_SIZE
  }

  return [...map.values()].slice(0, limit)
}

/**
 * 撤销一次导入：按 batch_id 删除该批次全部记录，返回删除的 ODS 条数
 *
 * 走 RPC 按 drop → dwd → ods 顺序删除。不能直接删 bill_ods：
 * bill_dwd.ods_id 的外键是 ON DELETE SET NULL，会先把 dwd 行的 ods_id 置空，
 * 触发 check 约束 bill_dwd_ods_source_check（import 行必须有 ods_id），整笔回滚。
 */
export async function deleteOdsBatch(batchId: string): Promise<number> {
  const supabase = await requireSupabase()
  const { data, error } = await supabase.rpc('delete_bill_batch', { p_batch_id: batchId })
  if (error) throw error
  const result = (data ?? null) as { ods_count?: number } | null
  return result?.ods_count ?? 0
}

/** 账单明细（预览用，默认最近 200 条；可按批次过滤，时间倒序） */
export async function fetchOdsBills(params?: {
  batchId?: string
  limit?: number
}): Promise<OdsBillRow[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  let query = scoped(
    supabase
      .from('bill_ods')
      .select(
        'id, source, batch_id, category_id, trade_time, trade_type, counterparty, account, commodity, direction, amount, pay_method, status, trade_no, merchant_no, remark, raw_data, creator_id, creator_name, created_at',
      ),
    familyId,
  )
  // 手动记账没有批次号，聚合时会归到「(无批次号)」，这里用 is null 查询
  if (params?.batchId === '(无批次号)') query = query.is('batch_id', null)
  else if (params?.batchId) query = query.eq('batch_id', params.batchId)

  const { data, error } = await query
    .order('trade_time', { ascending: false, nullsFirst: false })
    .limit(params?.limit ?? 200)

  if (error) throw error
  return (data ?? []) as OdsBillRow[]
}

/** 统计页聚合结果：一个时间桶的收支 */
export type StatBucketRow = {
  bucket: string
  total_expense: number
  total_income: number
}

/** 统计页分类聚合结果 */
export type StatCategoryRow = {
  category_id: string | null
  /** 数据库返回的分类名（分类表被删时兜底展示） */
  category_name?: string | null
  total_expense: number
}

/** 统计页筛选参数（与 RPC / 明细分页共用） */
export type StatFilterParams = {
  year: string | null
  /** 'all' 或不传表示全年 */
  month?: string
  /** 具体某天 YYYY-MM-DD，传了它则忽略 month，只查这一天 */
  date?: string | null
  categoryIds?: string[] | null
  /** 下钻选中的分类 id（一级分类会展开其全部二级分类） */
  categoryId?: string | null
  /** 精确匹配一级分类下「未细分」的行（category_id = 该一级且 subcategory_id 为空） */
  exactTopId?: string | null
  /** 精确匹配某个二级分类（兼容老形态：category_id = 该二级且 subcategory_id 为空） */
  exactSubId?: string | null
  /** 钻「其他」时把没有分类的账单也带出来（统计里这些行已并入「其他」） */
  includeUncategorized?: boolean
  /** 登记人多选：空 / 不传 = 全部 */
  creators?: string[] | null
  /** 只看收入 / 支出 */
  nature?: 'income' | 'expense' | null
  minAmount?: number | null
  maxAmount?: number | null
  excludeZero?: boolean
}

/** 可选年份（用于年份下拉，避免拉全量明细） */
export async function fetchBillStatYears(): Promise<string[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []
  const { data, error } = await supabase.rpc('get_bill_years', { p_family_id: familyId })
  if (error) throw error
  return ((data ?? []) as { year_str: string }[]).map((row) => row.year_str)
}

/** 可选登记人 */
export async function fetchBillStatCreators(): Promise<string[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []
  const { data, error } = await supabase.rpc('get_bill_creators', { p_family_id: familyId })
  if (error) throw error
  return ((data ?? []) as { creator: string }[]).map((row) => row.creator)
}

/** 统计页时间桶聚合：数据库端计算 get_bill_stats，前端只拿几十行 */
export async function fetchMonthlySummary(
  params: StatFilterParams & { granularity: 'day' | 'month' | 'year' },
): Promise<StatBucketRow[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []

  const { data, error } = await supabase.rpc('get_bill_stats', {
    p_family_id: familyId,
    p_year: params.year ? Number(params.year) : null,
    p_month: params.month && params.month !== 'all' ? Number(params.month) : null,
    p_granularity: params.granularity,
    p_category_ids: params.categoryIds && params.categoryIds.length > 0 ? params.categoryIds : null,
    p_creators: params.creators && params.creators.length > 0 ? params.creators : null,
    p_min_amount: params.minAmount ?? null,
    p_max_amount: params.maxAmount ?? null,
    p_exclude_zero: params.excludeZero ?? false,
  })

  if (error) throw error
  return ((data ?? []) as StatBucketRow[]).map((row) => ({
    bucket: row.bucket,
    total_expense: Number(row.total_expense),
    total_income: Number(row.total_income),
  }))
}

/**
 * 按二级分类聚合日 / 月金额。
 *
 * get_bill_stats 只按 bill_ods.category_id（一级）过滤，二级分类的 id 匹配不到任何行，
 * 所以二级筛选改用明细表分页拉取后在本地汇总，与日明细列表同源，口径天然一致。
 */
export async function fetchSubcategoryBucketStats(params: {
  year: string
  /** 传了就是月视图（按日分桶），不传是年视图（按月分桶） */
  month?: number | null
  subCategoryId: string
  creators?: string[] | null
  granularity: 'day' | 'month'
}): Promise<StatBucketRow[]> {
  const pageSize = 500
  const sums = new Map<string, { expense: number; income: number }>()

  for (let offset = 0; offset < 20_000; offset += pageSize) {
    const rows = await fetchStatBillsPage({
      year: params.year,
      month: params.month ? String(params.month) : 'all',
      categoryId: params.subCategoryId,
      creators: params.creators,
      offset,
      limit: pageSize,
    })
    for (const bill of rows) {
      const tradeTime = bill.trade_time ?? ''
      const bucket =
        params.granularity === 'day' ? tradeTime.slice(0, 10) : tradeTime.slice(0, 7)
      if (bucket.length < 7) continue
      const entry = sums.get(bucket) ?? { expense: 0, income: 0 }
      const amount = Number(bill.net_amount ?? 0)
      if ((bill.transaction_nature ?? 'expense') === 'income') entry.income += amount
      else entry.expense += amount
      sums.set(bucket, entry)
    }
    if (rows.length < pageSize) break
  }

  return [...sums.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([bucket, value]) => ({
      bucket,
      total_expense: value.expense,
      total_income: value.income,
    }))
}

/** 分类钻取的一行：一级或二级分类在该口径下的合计 */
export type CategoryBreakdownRow = {
  category_id: string
  /** true = 一级分类行；false = 二级分类行 */
  is_top: boolean
  total_expense: number
  total_income: number
  bill_count: number
  /** 分方向笔数：明细列表只取一个方向，截断提示要用对应方向的笔数 */
  expense_count: number
  income_count: number
}

/**
 * 分类钻取汇总：基于清洗后的 bill_dwd，一级合计 = Σ二级 = Σ明细，三层口径一致。
 * topId 传 null 列出所有一级分类；传某一级分类 id 则列出其下二级分类
 * （直接记在该一级、未细分的行会以该一级 id 出现）。
 */
export async function fetchCategoryBreakdown(params: {
  year: string
  month?: string | null
  creators?: string[] | null
  topId?: string | null
  /** 金额下限（筛大额明细用）：null = 不限 */
  minAmount?: number | null
}): Promise<CategoryBreakdownRow[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []

  const { data, error } = await supabase.rpc('get_bill_category_breakdown', {
    p_family_id: familyId,
    p_year: params.year ? Number(params.year) : null,
    p_month: params.month && params.month !== 'all' ? Number(params.month) : null,
    p_creators: params.creators && params.creators.length > 0 ? params.creators : null,
    p_top_id: params.topId || null,
    p_min_amount: typeof params.minAmount === 'number' ? params.minAmount : null,
    p_max_amount: null,
  })
  if (error) throw error

  // numeric 列经 PostgREST 返回可能是字符串，统一转成数字
  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    category_id: String(row.category_id),
    is_top: Boolean(row.is_top),
    total_expense: Number(row.total_expense ?? 0),
    total_income: Number(row.total_income ?? 0),
    bill_count: Number(row.bill_count ?? 0),
    expense_count: Number(row.expense_count ?? 0),
    income_count: Number(row.income_count ?? 0),
  }))
}

/**
 * 单条明细的原始数据：bill_dwd.raw_data（jsonb，导入时整行原样写入）。
 * 列表不加载它，点开弹窗时再按 id 取，避免列表和统计分页被大字段拖慢。
 */
export async function fetchBillRawData(billId: string): Promise<Record<string, string> | null> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('bill_dwd').select('raw_data'),
    familyId,
  )
    .eq('id', billId)
    .maybeSingle()
  if (error) throw error

  const raw = (data as { raw_data?: Record<string, unknown> | null } | null)?.raw_data
  if (!raw) return null

  const entries: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || value === undefined || value === '') continue
    entries[key] = typeof value === 'string' ? value : JSON.stringify(value)
  }
  return Object.keys(entries).length > 0 ? entries : null
}

/** 统计页支出分类聚合（饼图）：get_bill_category_summary 按月/年过滤 */
export async function fetchCategorySummary(params: StatFilterParams): Promise<StatCategoryRow[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []

  const { data, error } = await supabase.rpc('get_bill_category_summary', {
    p_family_id: familyId,
    p_year: params.year ? Number(params.year) : null,
    p_month: params.month && params.month !== 'all' ? Number(params.month) : null,
    p_category_ids: params.categoryIds && params.categoryIds.length > 0 ? params.categoryIds : null,
    p_creators: params.creators && params.creators.length > 0 ? params.creators : null,
    p_min_amount: params.minAmount ?? null,
    p_max_amount: params.maxAmount ?? null,
    p_exclude_zero: params.excludeZero ?? false,
  })

  if (error) throw error
  return ((data ?? []) as StatCategoryRow[]).map((row) => ({
    category_id: row.category_id,
    category_name: row.category_name ?? null,
    total_expense: Number(row.total_expense),
  }))
}

type ResolvedCategoryFilter = {
  /** PostgREST or 条件 */
  filter: string
  /** 一级分类下的二级分类 id 集合 */
  subIds: string[]
}

/** 分类层级解析缓存：同一分类在 60 秒内只查一次 bill_categories */
const categoryFilterCache = new Map<string, { value: ResolvedCategoryFilter; at: number }>()
const CATEGORY_FILTER_TTL = 60_000

/**
 * 下钻分类 → PostgREST or 条件。
 * 直接查 bill_categories 判断层级，不依赖页面里可能未加载 / 已过期的分类列表：
 *   一级分类：category_id.eq.ID,subcategory_id.in.(ID, 全部二级分类...)
 *   二级分类：subcategory_id.eq.ID
 */
async function resolveCategoryFilter(selectedId: string): Promise<ResolvedCategoryFilter> {
  const cached = categoryFilterCache.get(selectedId)
  if (cached && Date.now() - cached.at < CATEGORY_FILTER_TTL) return cached.value

  const supabase = await requireSupabase()
  const { data: self, error: selfError } = await supabase
    .from('bill_categories')
    .select('id, parent_id')
    .eq('id', selectedId)
    .maybeSingle()
  if (selfError) throw selfError

  let subIds: string[] = []
  if (!self?.parent_id) {
    // 一级分类：带出全部二级分类
    const { data: children, error: childrenError } = await supabase
      .from('bill_categories')
      .select('id')
      .eq('parent_id', selectedId)
    if (childrenError) throw childrenError
    subIds = (children ?? []).map((row) => row.id as string)
  }

  // 两列都匹配整棵子树：明细数据可能把分类写在 category_id，
  // 也可能只写 subcategory_id，只查单列就会漏掉另一半账单。
  const ids = [selectedId, ...subIds].join(',')
  const value: ResolvedCategoryFilter = {
    filter: `category_id.in.(${ids}),subcategory_id.in.(${ids})`,
    subIds,
  }

  categoryFilterCache.set(selectedId, { value, at: Date.now() })
  return value
}

/** 解析下钻分类的 or 条件（带日志），明细列表与顶部合计共用 */
async function buildStatCategoryFilter(params: {
  categoryId?: string | null
  categoryIds?: string[] | null
  exactTopId?: string | null
  exactSubId?: string | null
  includeUncategorized?: boolean
}): Promise<string | null> {
  // 分类钻取：只看这一个分类本身，不展开子树。
  // 库里新数据写 category_id=一级 + subcategory_id=二级，老数据把二级写在 category_id，
  // 所以「二级」和「一级未细分」必须用不同条件，否则会互相串数据。
  if (params.exactSubId) {
    const id = params.exactSubId
    // 新形态写在 subcategory_id；老形态写在 category_id 且没有下钻到二级
    return `subcategory_id.eq.${id},and(category_id.eq.${id},subcategory_id.is.null)`
  }
  if (params.exactTopId) {
    const id = params.exactTopId
    // 一级的「未细分」：只算直接记在该一级、没有细分到二级的行
    const parts = [`and(category_id.eq.${id},subcategory_id.is.null)`]
    // 无分类的账单在统计里并入「其他」，钻「其他」时一起带出
    if (params.includeUncategorized) parts.push('category_id.is.null')
    return parts.join(',')
  }
  if (!params.categoryId) {
    return params.categoryIds && params.categoryIds.length > 0
      ? categoryIdOr(params.categoryIds)
      : null
  }
  try {
    const resolved = await resolveCategoryFilter(params.categoryId)
    console.log(
      '[BillsStats] 当前查询的分类条件:',
      params.categoryId,
      '对应的子分类IDs:',
      resolved.subIds,
      '查询条件:',
      resolved.filter,
    )
    return resolved.filter
  } catch (err) {
    // 分类表读取失败时，退回前端已展开的子树 ids，避免整个查询报错
    console.warn('[BillsStats] 解析分类层级失败，退回前端展开结果:', err)
    const subIds = (params.categoryIds ?? []).filter((id) => id !== params.categoryId)
    console.log('[BillsStats] 当前查询的分类条件:', params.categoryId, '对应的子分类IDs:', subIds)
    return categoryOrFilter(params.categoryId, params.categoryIds)
  }
}

/** 分类筛选 → id 数组（供 RPC 的 uuid[] 参数使用）：一级分类带出全部二级 */
async function resolveCategoryIdList(params: {
  categoryId?: string | null
  categoryIds?: string[] | null
}): Promise<string[] | null> {
  if (!params.categoryId) {
    return params.categoryIds && params.categoryIds.length > 0 ? [...params.categoryIds] : null
  }
  try {
    const resolved = await resolveCategoryFilter(params.categoryId)
    return [params.categoryId, ...resolved.subIds]
  } catch (err) {
    console.warn('[Bills] 解析分类层级失败，使用前端展开结果:', err)
    return params.categoryIds && params.categoryIds.length > 0
      ? [...params.categoryIds]
      : [params.categoryId]
  }
}

/** 统计页明细：查中间层 bill_dwd，服务端分页，每次 50 条 */
export async function fetchStatBillsPage(
  params: StatFilterParams & { offset: number; limit: number },
): Promise<StatBill[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()

  let query = scoped(
    supabase
      .from('bill_dwd')
      .select(
        'id, source, trade_time, commodity, net_amount, transaction_nature, direction, category_id, subcategory_id, creator_name',
      ),
    familyId,
  )

  if (params.date) {
    const start = `${params.date}T00:00:00`
    const next = new Date(`${params.date}T00:00:00`)
    next.setDate(next.getDate() + 1)
    const end = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(
      next.getDate(),
    ).padStart(2, '0')}T00:00:00`
    query = query.gte('trade_time', start).lt('trade_time', end)
  } else if (params.year) {
    const { start, end } = monthBounds(params.year, params.month)
    query = query.gte('trade_time', start).lt('trade_time', end)
  }
  // 下钻分类：以 category_id 为准，实时解析父子层级后拼 or 条件
  const categoryFilter = await buildStatCategoryFilter(params)
  if (categoryFilter) query = query.or(categoryFilter)
  if (params.creators && params.creators.length > 0) {
    query = query.in('creator_name', params.creators)
  }
  // 支出侧口径：除 income 以外的全部（含 transfer / investment / other），与统计 RPC 保持一致
  if (params.nature === 'income') {
    query = query.eq('transaction_nature', 'income')
  } else if (params.nature === 'expense') {
    query = query.or('transaction_nature.neq.income,transaction_nature.is.null')
  }
  if (params.excludeZero) query = query.neq('net_amount', 0)
  if (typeof params.minAmount === 'number') query = query.gte('net_amount', params.minAmount)
  if (typeof params.maxAmount === 'number') query = query.lte('net_amount', params.maxAmount)

  const { data, error } = await query
    .order('trade_time', { ascending: false, nullsFirst: false })
    .order('id', { ascending: true })
    .range(params.offset, params.offset + params.limit - 1)

  if (error) throw error
  const rows = (data ?? []) as StatBill[]

  // 下钻排查：分类条件命中但时间条件下为空时，打印去掉时间后的条数
  if (rows.length === 0 && params.categoryId && categoryFilter) {
    try {
      const probe = await scoped(
        supabase.from('bill_dwd').select('id', { count: 'exact', head: true }),
        familyId,
      ).or(categoryFilter)
      console.warn('[BillsStats] 明细为空，该分类条件在全时间范围内的账单数:', probe.count, {
        year: params.year,
        month: params.month,
      })
    } catch (probeError) {
      console.warn('[BillsStats] 明细诊断查询失败:', probeError)
    }
  }

  return rows
}

/**
 * 明细页顶部合计：与明细列表使用完全相同的筛选条件（含分类父子展开），
 * 在数据库端用聚合函数求和，避免「列表有数据、汇总为 0」。
 */
export async function fetchStatBillsTotals(
  params: StatFilterParams,
): Promise<{ income: number; expense: number }> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const categoryFilter = await buildStatCategoryFilter(params)

  let query = scoped(
    supabase.from('bill_dwd').select('transaction_nature, net_amount.sum()'),
    familyId,
  )
  if (params.date) {
    const start = `${params.date}T00:00:00`
    const next = new Date(`${params.date}T00:00:00`)
    next.setDate(next.getDate() + 1)
    const end = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(
      next.getDate(),
    ).padStart(2, '0')}T00:00:00`
    query = query.gte('trade_time', start).lt('trade_time', end)
  } else if (params.year) {
    const { start, end } = monthBounds(params.year, params.month)
    query = query.gte('trade_time', start).lt('trade_time', end)
  }
  if (categoryFilter) query = query.or(categoryFilter)
  if (params.creators && params.creators.length > 0) {
    query = query.in('creator_name', params.creators)
  }
  // 支出侧口径：除 income 以外的全部（含 transfer / investment / other），与统计 RPC 保持一致
  if (params.nature === 'income') {
    query = query.eq('transaction_nature', 'income')
  } else if (params.nature === 'expense') {
    query = query.or('transaction_nature.neq.income,transaction_nature.is.null')
  }
  if (params.excludeZero) query = query.neq('net_amount', 0)
  if (typeof params.minAmount === 'number') query = query.gte('net_amount', params.minAmount)
  if (typeof params.maxAmount === 'number') query = query.lte('net_amount', params.maxAmount)

  const { data, error } = await query
  if (error) throw error

  const rows = (data ?? []) as {
    transaction_nature?: string | null
    sum?: number | string | null
  }[]
  const sumOf = (kind: string) =>
    Number(rows.find((row) => row.transaction_nature === kind)?.sum ?? 0)
  return { income: sumOf('income'), expense: sumOf('expense') }
}

/** 手动给单条账单设置分类（categoryId 为 null 表示清空） */
export async function updateOdsBillCategory(id: string, categoryId: string | null) {
  const supabase = await requireSupabase()
  const { error } = await supabase
    .from('bill_ods')
    .update({ category_id: categoryId })
    .eq('id', id)
  if (error) throw error
}

// ──────────────────────────────────────────────────────────────────────────────
// 中间层 bill_dwd：由 bill_ods 触发器清洗后同步，前端只读这一层
// ──────────────────────────────────────────────────────────────────────────────

/** 中间层 bill_dwd 的一行：类型定义见 types/bill.ts */
export type DwdBillRow = BillDWD

/** 明细列表展示所需字段（与 types/bill.ts 的 BillDWD 对齐） */
const DWD_COLUMNS =
  'id, family_id, entry_source, source, trade_time, trade_type, counterparty, commodity, direction, original_amount, refund_amount, net_amount, transaction_nature, category_id, subcategory_id, category_source, creator_name, needs_review'

/** 明细列表的服务端筛选条件 */
export type DwdBillFilters = {
  batchId?: string
  /** 'YYYY' */
  year?: string
  /** 'all' = 全年；'1'..'12' = 具体月份 */
  month?: string
  /** 下钻选中的分类 id：由数据层实时展开父子分类，优先于 categoryIds */
  categoryId?: string
  categoryIds?: string[] | null
  /** 登记人多选：精确匹配 creator_name，空数组 = 全部 */
  creators?: string[] | null
  /** 关键词：商品 / 交易对方 / 备注 / 整行原始 JSON 模糊匹配 */
  keyword?: string
  minAmount?: number | null
  maxAmount?: number | null
  excludeZero?: boolean
}

/** 本地时间（北京时间）的年份；无时区的时间串直接取前 4 位 */
const bjYearOf = (timestamp: string) => {
  if (/^\d{4}-\d{2}-\d{2}/.test(timestamp) && !/(Z|[+-]\d{2}:?\d{2})$/.test(timestamp)) {
    return timestamp.slice(0, 4)
  }
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric' }).format(
    new Date(timestamp),
  )
}

/** 明细分页：每次取 limit 条，多取一条用于判断是否还有下一页 */
export async function fetchDwdBillsPage(
  params: DwdBillFilters & { offset?: number; limit?: number },
): Promise<{ rows: DwdBillRow[]; hasMore: boolean }> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const limit = params.limit ?? 50
  const offset = params.offset ?? 0
  const keyword = (params.keyword ?? '').trim()
  // 过滤掉会破坏 PostgREST or() 语法的字符（仅兜底查询需要）
  const safeKeyword = keyword.replace(/[,()%_\\]/g, '')

  // 与统计页共用：一级分类自动带出全部二级分类，两列都匹配
  const categoryFilter = await buildStatCategoryFilter({
    categoryId: params.categoryId,
    categoryIds: params.categoryIds,
  })

  /*
   * 关键词搜索优先走 RPC search_bill_dwd：
   * 由数据库把 raw_data::text 转成纯文本做 ILIKE，
   * 不与分页 / 时间 / 分类 / 金额等条件冲突（条件在 SQL 内一并生效）。
   * RPC 未部署时才退回下面的 PostgREST 查询。
   */
  if (keyword && params.batchId !== '(无批次号)') {
    const rpcCategoryIds = await resolveCategoryIdList(params)
    const { data: rpcData, error: rpcError } = await supabase.rpc('search_bill_dwd', {
      p_family_id: familyId,
      p_keyword: keyword,
      p_year: params.year ?? null,
      p_month: params.month ?? null,
      p_category_ids: rpcCategoryIds,
      p_creators: params.creators && params.creators.length > 0 ? params.creators : null,
      p_batch_id: params.batchId ?? null,
      p_min_amount: params.minAmount ?? null,
      p_max_amount: params.maxAmount ?? null,
      p_exclude_zero: params.excludeZero ?? false,
      p_limit: limit + 1,
      p_offset: offset,
    })

    if (!rpcError) {
      const list = (rpcData ?? []) as DwdBillRow[]
      return { rows: list.slice(0, limit), hasMore: list.length > limit }
    }

    const missingFunction =
      rpcError.code === 'PGRST202' || /search_bill_dwd/i.test(rpcError.message ?? '')
    if (!missingFunction) throw rpcError
    console.warn(
      '[Bills] search_bill_dwd 尚未创建，退回普通模糊查询:',
      rpcError.message,
    )
  }

  const buildQuery = (searchRawData: boolean) => {
    let query = scoped(supabase.from('bill_dwd').select(DWD_COLUMNS), familyId)

    if (params.batchId === '(无批次号)') query = query.is('batch_id', null)
    else if (params.batchId) query = query.eq('batch_id', params.batchId)

    if (params.year) {
      const { start, end } = monthBounds(params.year, params.month)
      query = query.gte('trade_time', start).lt('trade_time', end)
    }
    if (categoryFilter) query = query.or(categoryFilter)
    if (params.creators && params.creators.length > 0) {
      query = query.in('creator_name', params.creators)
    }
    if (params.excludeZero) query = query.neq('net_amount', 0)
    if (params.minAmount != null) query = query.gte('net_amount', params.minAmount)
    if (params.maxAmount != null) query = query.lte('net_amount', params.maxAmount)

    if (safeKeyword) {
      const like = `%${safeKeyword}%`
      const parts = [
        `commodity.ilike.${like}`,
        `counterparty.ilike.${like}`,
        `remark.ilike.${like}`,
      ]
      // PostgREST 支持列名后接类型转换，jsonb::text 可做整行模糊搜索
      if (searchRawData) parts.push(`raw_data::text.ilike.${like}`)
      query = query.or(parts.join(','))
    }

    return query
      .order('trade_time', { ascending: false, nullsFirst: false })
      .order('id', { ascending: true })
      .range(offset, offset + limit)
  }

  let { data, error } = await buildQuery(true)

  // 极端情况下 PostgREST 不支持 jsonb 转 text，退化为常规字段搜索
  if (error && keyword) {
    console.warn('[Bills] raw_data 搜索不可用，退化为字段搜索:', error.message)
    ;({ data, error } = await buildQuery(false))
  }

  if (error) throw error
  const list = (data ?? []) as DwdBillRow[]
  return { rows: list.slice(0, limit), hasMore: list.length > limit }
}

/** 年份下拉选项：取首尾交易时间生成连续年份（含今年） */
export async function fetchDwdYears(): Promise<string[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const base = () =>
    scoped(supabase.from('bill_dwd').select('trade_time'), familyId).not('trade_time', 'is', null)
  const [first, last] = await Promise.all([
    base().order('trade_time', { ascending: true }).limit(1),
    base().order('trade_time', { ascending: false }).limit(1),
  ])
  if (first.error) throw first.error
  if (last.error) throw last.error

  const thisYear = new Date().getFullYear()
  const firstAt = first.data?.[0]?.trade_time as string | undefined
  const lastAt = last.data?.[0]?.trade_time as string | undefined
  const startYear = firstAt ? Number(bjYearOf(firstAt)) : thisYear
  const endYear = lastAt ? Number(bjYearOf(lastAt)) : thisYear
  const top = Math.max(endYear, thisYear)
  const bottom = Math.min(startYear, thisYear)

  const years: string[] = []
  for (let year = top; year >= bottom; year -= 1) {
    if (Number.isFinite(year)) years.push(String(year))
  }
  return years.length > 0 ? years : [String(thisYear)]
}

/** 手动给单条 DWD 账单设置分类：一级写 category_id，二级同时写 subcategory_id */
export async function updateDwdBillCategory(id: string, categoryId: string | null) {
  const supabase = await requireSupabase()

  let parentId: string | null = null
  if (categoryId) {
    const { data, error } = await supabase
      .from('bill_categories')
      .select('parent_id')
      .eq('id', categoryId)
      .maybeSingle()
    if (error) throw error
    parentId = (data?.parent_id as string | null) ?? null
  }

  const { error } = await supabase
    .from('bill_dwd')
    .update({
      category_id: parentId ?? categoryId,
      subcategory_id: parentId ? categoryId : null,
      category_source: 'manual',
      needs_review: false,
    })
    .eq('id', id)
  if (error) throw error
}

/** 一键应用规则：分类匹配与批量回写全部在数据库完成，返回被更新的条数 */
export async function applyCategoryRules(): Promise<number> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) throw new Error('当前账号还没有加入家庭')

  const { data, error } = await supabase.rpc('apply_category_rules', { p_family_id: familyId })
  if (error) throw error
  return Number(data ?? 0)
}

// ──────────────────────────────────────────────────────────────────────────────
// 账单分类与归类规则
// ──────────────────────────────────────────────────────────────────────────────

export type { BillCategory, BillDWD, BillRule } from '@/types/bill'

/** 分类图标兜底 */
export { categoryIcon } from './bill-stats'

/** 新增 / 编辑规则的入参（priority 数字越小越优先） */
export type BillRuleInput = {
  categoryId: string
  ruleName: string
  priority: number
  source?: string | null
  direction?: string | null
  tradeTypePattern?: string | null
  counterpartyPattern?: string | null
  commodityPattern?: string | null
  matchType?: string
  amountMin?: number | null
  amountMax?: number | null
}

const CATEGORY_COLUMNS = 'id, parent_id, name, category_type, icon'

const RULE_COLUMNS =
  'id, rule_name, priority, source, direction, trade_type_pattern, counterparty_pattern, commodity_pattern, match_type, amount_min, amount_max, category_id'

export async function fetchBillCategories(): Promise<BillCategory[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('bill_categories').select(CATEGORY_COLUMNS),
    familyId,
  )
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data ?? []) as BillCategory[]
}

export async function insertBillCategory(params: {
  name: string
  icon: string
  categoryType: string
  /** 父级分类（二级分类）；不传表示一级分类 */
  parentId?: string | null
}) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await supabase
    .from('bill_categories')
    .insert({
      name: params.name,
      icon: params.icon,
      category_type: params.categoryType,
      enabled: true,
      is_system: false,
      ...(params.parentId ? { parent_id: params.parentId } : {}),
      ...familyPatch(familyId),
    })
    .select(CATEGORY_COLUMNS)
    .single()
  if (error) throw error
  return data as BillCategory
}

export async function updateBillCategory(id: string, params: { name: string; icon: string }) {
  const supabase = await requireSupabase()
  const { error } = await supabase
    .from('bill_categories')
    .update({ name: params.name, icon: params.icon })
    .eq('id', id)
  if (error) throw error
}

/** 删除分类，其下的规则由外键 on delete cascade 一并删除 */
export async function deleteBillCategory(id: string) {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('bill_categories').delete().eq('id', id)
  if (error) throw error
}

export async function fetchBillRules(): Promise<BillRule[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('bill_category_rules').select(RULE_COLUMNS),
    familyId,
  )
    .order('priority', { ascending: true })
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data ?? []) as BillRule[]
}

export async function insertBillRule(params: BillRuleInput) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await supabase
    .from('bill_category_rules')
    .insert({
      category_id: params.categoryId,
      rule_name: params.ruleName,
      priority: params.priority,
      source: params.source ?? null,
      direction: params.direction ?? null,
      trade_type_pattern: params.tradeTypePattern ?? null,
      counterparty_pattern: params.counterpartyPattern ?? null,
      commodity_pattern: params.commodityPattern ?? null,
      match_type: params.matchType ?? 'all',
      amount_min: params.amountMin ?? null,
      amount_max: params.amountMax ?? null,
      ...familyPatch(familyId),
    })
    .select(RULE_COLUMNS)
    .single()
  if (error) throw error
  return data as BillRule
}

export async function deleteBillRule(id: string) {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('bill_category_rules').delete().eq('id', id)
  if (error) throw error
}

/** 修改规则：所有匹配条件与所属分类都可调整 */
export async function updateBillRule(id: string, params: BillRuleInput) {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('bill_category_rules')
    .update({
      category_id: params.categoryId,
      rule_name: params.ruleName,
      priority: params.priority,
      source: params.source ?? null,
      direction: params.direction ?? null,
      trade_type_pattern: params.tradeTypePattern ?? null,
      counterparty_pattern: params.counterpartyPattern ?? null,
      commodity_pattern: params.commodityPattern ?? null,
      match_type: params.matchType ?? 'all',
      amount_min: params.amountMin ?? null,
      amount_max: params.amountMax ?? null,
    })
    .eq('id', id)
    .select(RULE_COLUMNS)
    .single()
  if (error) throw error
  return data as BillRule
}

/**
 * 游戏通关后打卡：写入 checkins（status = pending，待家长审核），不直接发星星。
 * stars 为家长确认后应发放的星星数（默认 1 颗），Boss 关等场景可通过 stars 传 3。
 */
export async function insertCheckin(taskId: string, checkinDate: string, stars = 1) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { error } = await supabase.from('checkins').upsert({
    task_id: taskId,
    checkin_date: checkinDate,
    status: 'pending',
    stars,
    ...familyPatch(familyId),
  })
  if (error) throw error
}

/** 今天是否已给该任务打过卡（媒体详情页「线下课打卡」状态用） */
export async function fetchTodayCheckin(taskId: string): Promise<boolean> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('checkins').select('task_id').eq('task_id', taskId).eq('checkin_date', todayStr()),
    familyId,
  ).limit(1)
  if (error) {
    console.warn('[Checkin] 查询今日打卡状态失败:', error.message)
    return false
  }
  return (data ?? []).length > 0
}

/** 拉取最近 N 天的打卡日期，用于统计累计/连续打卡天数 */
export async function fetchCheckinDates(days = 90): Promise<string[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []

  // 以北京时间为准：UTC 直接偏移会卡在时区边界
  const sinceStr = shiftDate(todayStr(), -days)

  const { data, error } = await scoped(
    supabase.from('checkins').select('checkin_date'),
    familyId,
  )
    .gte('checkin_date', sinceStr)
    .neq('status', 'rejected')

  if (error) {
    console.warn('[Stats] 读取 checkins 失败:', error.message)
    return []
  }
  return (data ?? []).map((r) => String(r.checkin_date)).filter(Boolean)
}

/** 打卡记录 + task_id：用于统计页按具体任务筛选日历 */
export async function fetchCheckinTaskRecords(
  days = 90,
): Promise<{ date: string; taskId: string | null }[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []

  const sinceStr = shiftDate(todayStr(), -days)
  const { data, error } = await scoped(
    supabase.from('checkins').select('checkin_date, task_id'),
    familyId,
  )
    .gte('checkin_date', sinceStr)
    .neq('status', 'rejected')
    .order('checkin_date', { ascending: true })

  if (error) {
    console.warn('[Stats] 读取打卡任务记录失败:', error.message)
    return []
  }

  return (data ?? []).map((row) => ({
    date: String(row.checkin_date ?? ''),
    taskId: row.task_id ? String(row.task_id) : null,
  }))
}

/** 学科打卡分布：返回每个学科的打卡次数（含学科名与颜色） */
export async function fetchSubjectCheckinCounts(): Promise<
  { subjectId: string; name: string; color: string | null; count: number }[]
> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []

  const { data, error } = await scoped(
    supabase.from('checkins').select(
      `task_id,
       tasks ( subject_id, subjects ( id, name, color ) )`,
    ),
    familyId,
  )

  if (error) {
    console.warn('[Stats] 读取学科打卡分布失败:', error.message)
    return []
  }

  const map = new Map<string, { name: string; color: string | null; count: number }>()
  for (const row of data ?? []) {
    const tasks = Array.isArray(row?.tasks) ? row.tasks[0] : row?.tasks
    const subjects = Array.isArray(tasks?.subjects) ? tasks?.subjects[0] : tasks?.subjects
    if (!subjects?.id) continue
    const cur = map.get(subjects.id)
    if (cur) cur.count += 1
    else map.set(subjects.id, { name: subjects.name ?? '未知', color: subjects.color ?? null, count: 1 })
  }
  return Array.from(map, ([subjectId, v]) => ({ subjectId, ...v })).sort((a, b) => b.count - a.count)
}

/** 最近打卡流水：按 created_at 倒序，关联任务标题 */
export async function fetchRecentCheckins(limit = 10): Promise<
  { taskId: string; taskTitle: string | null; checkinDate: string; createdAt: string }[]
> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []

  const { data, error } = await scoped(
    supabase.from('checkins').select(
      `task_id, checkin_date, created_at,
       tasks ( title )`,
    ),
    familyId,
  )
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) {
    console.warn('[Stats] 读取最近打卡失败:', error.message)
    return []
  }

  return (data ?? []).map((r) => {
    const tasks = Array.isArray(r?.tasks) ? r.tasks[0] : r?.tasks
    return {
      taskId: String(r.task_id),
      taskTitle: tasks?.title ?? null,
      checkinDate: String(r.checkin_date ?? ''),
      createdAt: String(r.created_at ?? ''),
    }
  })
}

// ──────────────────────────────────────────────────────────────────────────────
// 打卡审核（家长端）：待审核列表 / 通过 / 驳回 / 待办数量
// ──────────────────────────────────────────────────────────────────────────────

export type PendingCheckinItem = {
  id: string
  taskId: string | null
  taskTitle: string
  subjectName: string | null
  checkinDate: string
  createdAt: string
  /** 首答正确率百分制得分；线下课程无正确率时为 null */
  score: number | null
  /** 孩子端按学科规则预估、审核通过后发放的星星数 */
  stars: number
  /** 以 checkinDate 为终点的连续打卡天数（驳回不计），用于前端提示与发星里程碑判断 */
  streak: number
}

function notifyCheckinsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('checkins-changed'))
}

/**
 * 计算某个任务从 anchorDate（含）往前的连续打卡天数。
 * - 驳回（rejected）的打卡不计入；同一天多次打卡只算 1 天。
 * - 用 shiftDate 逐天减 1，正确处理跨月 / 跨年 / 时区。
 */
export async function computeStreakForTask(
  supabase: Awaited<ReturnType<typeof requireSupabase>>,
  familyId: string | null,
  taskId: string,
  anchorDate: string,
): Promise<number> {
  const { data } = await scoped(
    supabase
      .from('checkins')
      .select('checkin_date, status')
      .eq('task_id', taskId)
      .lte('checkin_date', anchorDate),
    familyId,
  )
  const dates = (data ?? [])
    .filter((row) => String(row.status ?? 'approved') !== 'rejected')
    .map((row) => String(row.checkin_date))
  return streakEndingAt(dates, anchorDate)
}

/** 家长端待审核打卡列表：按提交时间正序，先来先审 */
export async function fetchPendingCheckins(): Promise<PendingCheckinItem[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []

  const { data, error } = await scoped(
    supabase.from('checkins').select(
      `id, task_id, checkin_date, created_at, stars, score,
       tasks ( title, format, subjects ( name ) )`,
    ),
    familyId,
  )
    .eq('status', 'pending')
    .order('created_at', { ascending: true })

  if (error) {
    console.warn('[Approvals] 读取待审核打卡失败:', error.message)
    return []
  }

  const rows = data ?? []

  // 批量拉取相关任务的全部打卡记录，按任务分组得到「非驳回」的日期集合，
  // 用于计算每条待审记录以 checkinDate 为终点的连续天数（避免 N+1 查询）。
  const taskIds = [...new Set(rows.map((r) => r.task_id).filter((v): v is string => !!v))]
  const datesByTask: Record<string, Set<string>> = {}
  if (taskIds.length > 0) {
    const { data: history } = await scoped(
      supabase.from('checkins').select('task_id, checkin_date, status').in('task_id', taskIds),
      familyId,
    )
    for (const r of history ?? []) {
      if (String(r.status ?? 'approved') === 'rejected') continue
      const tid = String(r.task_id)
      if (!datesByTask[tid]) datesByTask[tid] = new Set()
      datesByTask[tid].add(String(r.checkin_date))
    }
  }

  return rows.map((row) => {
    const tasks = Array.isArray(row?.tasks) ? row.tasks[0] : row?.tasks
    const subjects = Array.isArray(tasks?.subjects) ? tasks.subjects[0] : tasks?.subjects
    const taskId = row.task_id ? String(row.task_id) : null
    const taskFormat = (tasks?.format as string | null | undefined) ?? null
    const score = typeof row.score === 'number' ? row.score : null
    const checkinDate = String(row.checkin_date ?? '')
    const streak =
      taskId && checkinDate && datesByTask[taskId]
        ? streakEndingAt(datesByTask[taskId], checkinDate)
        : 0
    // 以 tasks.format 判断授课形式：teacher 固定 2 颗，self 按得分
    const baseStars = baseStarsForCheckin(taskFormat, score)
    const streakBonus = streak > 0 && streak % 5 === 0 ? STREAK_BONUS_STARS : 0
    console.log('[Approvals] task format =', taskFormat, '| score =', score, '| baseStars =', baseStars)
    return {
      id: String(row.id),
      taskId,
      taskTitle: resolveTaskName(taskId, tasks?.title),
      subjectName: subjects?.name ?? null,
      checkinDate,
      createdAt: String(row.created_at ?? ''),
      score,
      // 以审核时重算的星星为准（修复旧逻辑「超过 5 天后每天都发奖励」的 Bug）
      stars: baseStars + streakBonus,
      streak,
    }
  })
}

/** 待审核数量（侧边栏红点） */
export async function fetchPendingCheckinCount(): Promise<number> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return 0
  const { count, error } = await supabase
    .from('checkins')
    .select('id', { count: 'exact', head: true })
    .eq('family_id', familyId)
    .eq('status', 'pending')
  if (error) {
    console.warn('[Approvals] 读取待审核数量失败:', error.message)
    return 0
  }
  return count ?? 0
}

/**
 * 家长确认打卡：checkins → approved，并写入 star_ledger 发放星星。
 * 发放数在审核时按 tasks.format 实时重算：
 *   - format = 'teacher'（老师授课）：无论提交视频/文字/图片，基础固定 2 颗。
 *   - format = 'self'（自学）：按 score 计算，100 分 3 颗、80 分及以上 2 颗、其他 1 颗。
 *   - 额外奖励：仅当该任务以 checkinDate 为终点的连续打卡天数是 5 的倍数（第 5/10/15…天）时 +3 颗；
 *     其余天数（如第 6、7 天）不发奖励，修复旧逻辑「满 5 天后每天都多发」的 Bug。
 * 使用 status = pending 作为条件更新，天然幂等，重复点击不会重复发星。
 * taskName 写入 star_ledger.task_name，供星星流水显示具体任务名。
 * @returns 实际发放的星星数（记录已被处理时返回 0）
 */
export async function approveCheckin(checkinId: string, taskName?: string | null): Promise<number> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()

  const { data, error } = await supabase
    .from('checkins')
    .update({ status: 'approved', reviewed_at: new Date().toISOString() })
    .eq('id', checkinId)
    .eq('family_id', familyId)
    .eq('status', 'pending')
    .select('id, task_id, checkin_date, score, stars')

  if (error) throw error
  const row = data?.[0]
  if (!row) return 0

  const taskId = row.task_id ? String(row.task_id) : null
  const checkinDate = String(row.checkin_date ?? '')
  const score = typeof row.score === 'number' ? row.score : null

  // 授课形式必须读 tasks.format：teacher（老师授课）固定 2 颗，self（自学）按得分
  let taskFormat: string | null = null
  if (taskId) {
    const { data: taskRow } = await scoped(
      supabase.from('tasks').select('format').eq('id', taskId),
      familyId,
    ).maybeSingle()
    taskFormat = (taskRow?.format as string | null | undefined) ?? null
  }
  const baseStars = baseStarsForCheckin(taskFormat, score)
  console.log('[ApproveCheckin] task format =', taskFormat, '| score =', score, '| baseStars =', baseStars)

  let bonus = 0
  if (taskId && checkinDate) {
    const streak = await computeStreakForTask(supabase, familyId, taskId, checkinDate)
    if (streak > 0 && streak % 5 === 0) bonus = STREAK_BONUS_STARS
  }
  const amount = baseStars + bonus

  // 回写实际发放的星星数，保证 checkins 记录与 star_ledger 流水一致
  if (typeof row.stars !== 'number' || row.stars !== amount) {
    await supabase.from('checkins').update({ stars: amount }).eq('id', checkinId)
  }

  if (amount > 0) {
    const { error: ledgerError } = await supabase
      .from('star_ledger')
      .insert({
        amount,
        reason: '家长审核通过打卡',
        task_name: taskName ?? null,
        ...familyPatch(familyId),
      })
    // 发星失败时回滚审核状态，避免出现「已通过但没给星」
    if (ledgerError) {
      await supabase
        .from('checkins')
        .update({ status: 'pending', reviewed_at: null })
        .eq('id', checkinId)
      throw ledgerError
    }
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('stars-changed'))
  }

  notifyCheckinsChanged()
  return amount
}

/** 家长驳回打卡：checkins → rejected，不发放星星 */
export async function rejectCheckin(checkinId: string): Promise<void> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { error } = await supabase
    .from('checkins')
    .update({ status: 'rejected', reviewed_at: new Date().toISOString() })
    .eq('id', checkinId)
    .eq('family_id', familyId)
    .eq('status', 'pending')
  if (error) throw error
  notifyCheckinsChanged()
}

// ──────────────────────────────────────────────────────────────────────────────
// 识字模块：literacy_chars / child_mastery
// ──────────────────────────────────────────────────────────────────────────────

export type LiteracyChar = {
  id: string
  level: number
  char: string
  pinyin: string | null
  lesson: number | null
  /** AI 生成的字卡数据，未填充时为 null（前端降级） */
  emoji?: string | null
  word?: string | null
  sentence?: string | null
}

export type MasteryStatus = 'mastered' | 'review'

const LITERACY_CHAR_COLUMNS = 'id, level, char, pinyin, lesson, emoji, word, sentence'

/** 某级别的全部汉字，按课次排序 */
export async function fetchLiteracyCharsByLevel(level: number): Promise<LiteracyChar[]> {
  const supabase = await requireSupabase()
  const query = (columns: string) =>
    supabase
      .from('literacy_chars')
      .select(columns)
      .eq('level', level)
      .order('lesson', { ascending: true })
      .order('created_at', { ascending: true })

  const primary = await query(LITERACY_CHAR_COLUMNS)
  if (!primary.error) return (primary.data ?? []) as LiteracyChar[]

  // 数据库还没加 emoji/word/sentence 字段时回退基础字段，避免识字页直接崩
  console.warn('[Literacy] 读取 AI 字卡字段失败，回退基础字段:', primary.error.message)
  const fallback = await query('id, level, char, pinyin, lesson')
  if (fallback.error) throw fallback.error
  return (fallback.data ?? []) as LiteracyChar[]
}

/** char_id → status 的映射，用于字卡/测试页回显掌握状态 */
export async function fetchMasteryMap(): Promise<Record<string, MasteryStatus>> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('child_mastery').select('char_id, status'),
    familyId,
  )
  if (error) throw error
  const map: Record<string, MasteryStatus> = {}
  for (const row of data ?? []) {
    if (row.char_id) map[row.char_id] = row.status as MasteryStatus
  }
  return map
}

/** 已认识字总数（跨级别） */
export async function countMasteredChars(): Promise<number> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { count, error } = await scoped(
    supabase.from('child_mastery').select('id', { count: 'exact', head: true }),
    familyId,
  ).eq('status', 'mastered')
  if (error) throw error
  return count ?? 0
}

/** 间隔复习节奏：掌握等级 1..6 对应的下次复习间隔（天） */
const REVIEW_INTERVAL_DAYS = [1, 3, 7, 15, 30, 60]

/** 写入掌握状态：按 char_id 唯一约束 upsert，同时维护复习等级与下次复习日期 */
export async function upsertMastery(charId: string, status: MasteryStatus) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  // char_id 上有全局唯一约束，必须用 onConflict upsert：
  // 「先查再插」在旧记录 family_id 为空/属其他家庭时会查不到而误走 insert，撞唯一约束
  const { data: existing, error: readError } = await supabase
    .from('child_mastery')
    .select('mastery_level')
    .eq('char_id', charId)
    .maybeSingle()
  if (readError) throw readError

  const currentLevel = Number(existing?.mastery_level ?? 0)
  // 手动标记不改变已有的复习等级：认识至少算 1 级，不认识打回 1 级
  const masteryLevel = status === 'mastered' ? Math.max(currentLevel, 1) : 1
  const intervalDays = REVIEW_INTERVAL_DAYS[masteryLevel - 1] ?? 1

  const { error } = await supabase.from('child_mastery').upsert(
    {
      char_id: charId,
      status,
      mastery_level: masteryLevel,
      next_review_date: shiftDate(todayStr(), intervalDays),
      updated_at: new Date().toISOString(),
      ...familyPatch(familyId),
    },
    { onConflict: 'char_id' },
  )
  if (error) throw error
}

/**
 * Step 3 听音结果回流，按艾宾浩斯节奏推进：
 * - 答错：等级重置为 1，明天必须再复习；
 * - 首次答对：1 级 → 2 级（3 天后）、2 级 → 3 级（7 天后）、
 *   3 级及以上保持 3 级（30 天后再考）。
 */
export async function applyQuizResult(charId: string, firstTryCorrect: boolean) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data: existing, error: readError } = await supabase
    .from('child_mastery')
    .select('mastery_level, correct_streak')
    .eq('char_id', charId)
    .maybeSingle()
  if (readError) throw readError

  const currentLevel = Number(existing?.mastery_level ?? 0)
  const currentStreak = Number(existing?.correct_streak ?? 0)

  let masteryLevel: number
  let intervalDays: number
  if (!firstTryCorrect) {
    masteryLevel = 1
    intervalDays = 1
  } else {
    const level = Math.max(currentLevel, 1)
    if (level === 1) {
      masteryLevel = 2
      intervalDays = 3
    } else if (level === 2) {
      masteryLevel = 3
      intervalDays = 7
    } else {
      masteryLevel = 3
      intervalDays = 30
    }
  }

  const { error } = await supabase.from('child_mastery').upsert(
    {
      char_id: charId,
      status: firstTryCorrect ? 'mastered' : 'review',
      mastery_level: masteryLevel,
      correct_streak: firstTryCorrect ? currentStreak + 1 : 0,
      next_review_date: shiftDate(todayStr(), intervalDays),
      updated_at: new Date().toISOString(),
      ...familyPatch(familyId),
    },
    { onConflict: 'char_id' },
  )
  if (error) throw error
}

/** 打卡后写入 learning_records（识字模块的学习得分记录，detail 可存古诗名等） */
export async function insertLearningRecord(params: {
  recordDate: string
  subject: string
  module: string
  newCount: number
  reviewCount: number
  totalCount: number
  firstTryCorrect: number
  score: number
  detail?: string | null
}) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { error } = await supabase.from('learning_records').insert({
    record_date: params.recordDate,
    subject: params.subject,
    module: params.module,
    new_count: params.newCount,
    review_count: params.reviewCount,
    total_count: params.totalCount,
    first_try_correct: params.firstTryCorrect,
    score: params.score,
    detail: params.detail ?? null,
    ...familyPatch(familyId),
  })
  if (error) throw error
}

/** 按 id 取单首古诗（本周古诗缓存回读） */
export async function fetchPoemById(id: string): Promise<Poem | null> {
  const supabase = await requireSupabase()
  const { data, error } = await supabase.from('poems').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  return (data as Poem | null) ?? null
}

/** 以前挑战过的古诗名（learning_records.module = '识字古诗'，诗名存在 detail） */
export async function fetchLearnedPoemTitles(): Promise<string[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('learning_records').select('detail'),
    familyId,
  ).eq('module', '识字古诗')
  if (error) throw error
  return (data ?? [])
    .map((row) => (row.detail as string | null)?.trim())
    .filter((title): title is string => Boolean(title))
}

/** 按 id 批量取字卡（保留传入顺序）；今日任务用 id 锁定后回读 */
export async function fetchLiteracyCharsByIds(ids: string[]): Promise<LiteracyChar[]> {
  if (ids.length === 0) return []
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('literacy_chars')
    .select(LITERACY_CHAR_COLUMNS)
    .in('id', ids)
  if (error) throw error
  const byId = new Map((data ?? []).map((row) => [row.id as string, row as LiteracyChar]))
  return ids.map((id) => byId.get(id)).filter((c): c is LiteracyChar => Boolean(c))
}

/**
 * 今日待复习的字：next_review_date <= 今天的所有记录（mastered / review 都算），
 * 随机取 limit 个，保证已「认识」的字到期也会重新出现。
 */
export async function fetchDueReviewChars(today: string, limit: number): Promise<LiteracyChar[]> {
  if (limit <= 0) return []
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('child_mastery').select('char_id').lte('next_review_date', today),
    familyId,
  )
  if (error) throw error
  const ids = (data ?? []).map((row) => row.char_id as string).filter(Boolean)
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
  }
  return fetchLiteracyCharsByIds(ids.slice(0, limit))
}

/**
 * 某级别里还没学过（child_mastery 无任何记录）的字，随机取 limit 个。
 * 已学黑名单取 child_mastery 全部 char_id（mastered / review 都算），
 * 关联键是 child_mastery.char_id → literacy_chars.id。
 * 当前级别的新字池空了时，自动向更高一级取字，避免重复学习已掌握的字。
 */
export async function fetchUnseenChars(level: number, limit: number): Promise<LiteracyChar[]> {
  if (limit <= 0) return []
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const [charsRes, seenRes] = await Promise.all([
    // 当前级别及更高一级的字库，按级别升序，用于判断该级别是否已学完
    supabase
      .from('literacy_chars')
      .select(LITERACY_CHAR_COLUMNS)
      .gte('level', level)
      .order('level', { ascending: true }),
    // 黑名单：所有已学记录（不管 mastered 还是 review）
    scoped(supabase.from('child_mastery').select('char_id'), familyId),
  ])
  if (charsRes.error) throw charsRes.error
  if (seenRes.error) throw seenRes.error

  const seenIds = new Set(
    (seenRes.data ?? []).map((row) => row.char_id as string).filter(Boolean),
  )
  const pool = ((charsRes.data ?? []) as LiteracyChar[]).filter((char) => !seenIds.has(char.id))
  if (pool.length === 0) return []

  // 取新字池里级别最低的一组（当前级别学完会自动落到下一个级别）
  const poolLevel = Math.min(...pool.map((char) => char.level))
  const sameLevel = pool.filter((char) => char.level === poolLevel)
  for (let i = sameLevel.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[sameLevel[i], sameLevel[j]] = [sameLevel[j], sameLevel[i]]
  }
  return sameLevel.slice(0, limit)
}

/** 所有 status='mastered' 的汉字（去重、按级别课次排序）—— 用于 AI 故事 */
export async function fetchMasteredChars(): Promise<string[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data: rows, error } = await scoped(
    supabase.from('child_mastery').select('char_id'),
    familyId,
  ).eq('status', 'mastered')
  if (error) throw error

  const ids = (rows ?? []).map((r) => r.char_id).filter(Boolean)
  if (ids.length === 0) return []

  const { data: chars, error: charError } = await supabase
    .from('literacy_chars')
    .select('char, level, lesson')
    .in('id', ids)
    .order('level', { ascending: true })
    .order('lesson', { ascending: true })
  if (charError) throw charError

  const seen = new Set<string>()
  const result: string[] = []
  for (const row of chars ?? []) {
    if (row.char && !seen.has(row.char)) {
      seen.add(row.char)
      result.push(row.char)
    }
  }
  return result
}

/** 已掌握汉字（带拼音，按字去重）—— 冒险岛语文题优先从中抽取 */
export async function fetchMasteredCharsWithPinyin(): Promise<{ char: string; pinyin: string | null }[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data: rows, error } = await scoped(
    supabase.from('child_mastery').select('char_id'),
    familyId,
  ).eq('status', 'mastered')
  if (error) throw error

  const ids = (rows ?? []).map((r) => r.char_id).filter(Boolean)
  if (ids.length === 0) return []

  const { data: chars, error: charError } = await supabase
    .from('literacy_chars')
    .select('char, pinyin')
    .in('id', ids)
  if (charError) throw charError

  const seen = new Set<string>()
  const result: { char: string; pinyin: string | null }[] = []
  for (const row of chars ?? []) {
    if (row.char && !seen.has(row.char)) {
      seen.add(row.char)
      result.push({ char: row.char, pinyin: (row.pinyin as string | null) ?? null })
    }
  }
  return result
}

/** 冒险岛已通关的关卡号列表 —— 地图页/关卡页同步进度用（表不存在时返回空数组） */
export async function fetchAdventurePassedLevels(): Promise<number[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('adventure_progress').select('level_id'),
    familyId,
  )
  if (error) {
    // 表未建（42P01）等场景降级为本地进度
    console.warn('[Adventure] 读取 adventure_progress 失败，降级为仅本地进度:', error.message)
    return []
  }
  const levels = (data ?? [])
    .map((row) => row.level_id)
    .filter((item): item is number => typeof item === 'number')
  return Array.from(new Set(levels))
}

/** 写入一条通关记录（表不存在时静默跳过，不影响本地解锁） */
export async function insertAdventureProgress(level: number) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { error } = await supabase
    .from('adventure_progress')
    .insert({ level_id: level, ...familyPatch(familyId) })
  if (error) {
    console.warn('[Adventure] 写入 adventure_progress 失败（已保留本地进度）:', error.message)
  }
}

export type AdventureLevel = {
  level_number: number
  is_boss: boolean
  difficulty_max: number
}

/** adventure_levels 表未建时的默认 20 关：每 5 关一个 Boss，难度按关卡公式递增 */
export function buildDefaultAdventureLevels(): AdventureLevel[] {
  return Array.from({ length: 20 }, (_, i) => {
    const n = i + 1
    return {
      level_number: n,
      is_boss: n % 5 === 0,
      difficulty_max: Math.min(5 + Math.floor((n - 1) / 3) * 5, 20),
    }
  })
}

/** 冒险岛关卡配置：按 level_number 升序（表不存在时返回空数组，调用方用默认配置兜底） */
export async function fetchAdventureLevels(): Promise<AdventureLevel[]> {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('adventure_levels')
    .select('level_number, is_boss, difficulty_max')
    .order('level_number', { ascending: true })
  if (error) {
    console.warn('[Adventure] 读取 adventure_levels 失败，使用默认关卡配置:', error.message)
    return []
  }
  return (data ?? []) as AdventureLevel[]
}

/** status='review' 的汉字 —— 字卡练习的默认牌堆 */
export async function fetchReviewChars(): Promise<LiteracyChar[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data: rows, error } = await scoped(
    supabase.from('child_mastery').select('char_id'),
    familyId,
  ).eq('status', 'review')
  if (error) throw error

  const ids = (rows ?? []).map((r) => r.char_id).filter(Boolean)
  if (ids.length === 0) return []

  const { data: chars, error: charError } = await supabase
    .from('literacy_chars')
    .select(LITERACY_CHAR_COLUMNS)
    .in('id', ids)
    .order('level', { ascending: true })
    .order('lesson', { ascending: true })
  if (charError) throw charError
  return (chars ?? []) as LiteracyChar[]
}

/** 找到「识字」这个线上任务 —— 故事页打卡用它的 task_id */
export async function fetchLiteracyTaskId(): Promise<string | null> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(supabase.from('tasks').select('id'), familyId)
    .eq('type', 'online')
    .eq('title', '识字')
    .limit(1)
    .maybeSingle()
  if (error) throw error
  return data?.id ?? null
}

/** 随机抽 count 个汉字（字库不大，全量拉取后本地洗牌） */
export async function fetchRandomLiteracyChars(count: number): Promise<LiteracyChar[]> {
  const supabase = await requireSupabase()
  const { data, error } = await supabase.from('literacy_chars').select(LITERACY_CHAR_COLUMNS)
  if (error) throw error
  const all = (data ?? []) as LiteracyChar[]
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[all[i], all[j]] = [all[j], all[i]]
  }
  return all.slice(0, count)
}

// ──────────────────────────────────────────────────────────────────────────────
// 古诗诵读：poems
// ──────────────────────────────────────────────────────────────────────────────

export type Poem = {
  id: string
  title: string
  author: string | null
  /** 每句一个元素（含标点） */
  content: string[]
  category: string | null
  level: number | null
}

/** 全部古诗，按级别排序 */
export async function fetchPoems(): Promise<Poem[]> {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('poems')
    .select('id, title, author, content, category, level')
    .order('level', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data ?? []).map((row) => ({
    id: row.id as string,
    title: row.title as string,
    author: row.author ?? null,
    content: Array.isArray(row.content) ? (row.content as string[]) : [],
    category: row.category ?? null,
    level: row.level ?? null,
  }))
}

// ──────────────────────────────────────────────────────────────────────────────
// weekly_templates
// ──────────────────────────────────────────────────────────────────────────────

export async function fetchWeeklyTemplatesWithTasks() {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('weekly_templates').select(
      `
        *,
        tasks ( id, title, type, description, format, subject_id,
          subjects ( id, name, color )
        )
      `.trim(),
    ),
    familyId,
  ).order('day_of_week', { ascending: true })
  if (error) throw error
  // 临时任务（specific_date 非空）不进每周计划编辑页
  return (data ?? []).filter((row) => !row.specific_date)
}

export async function insertWeeklyTemplate(task_id: string, day_of_week: Weekday) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await supabase
    .from('weekly_templates')
    .insert({ task_id, day_of_week, ...familyPatch(familyId) })
    .select('id, day_of_week, task_id')
    .single()
  if (error) throw error
  return data
}

export async function deleteWeeklyTemplate(id: string) {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('weekly_templates').delete().eq('id', id)
  if (error) throw error
}

// ──────────────────────────────────────────────────────────────────────────────
// schedules
// ──────────────────────────────────────────────────────────────────────────────

export async function fetchSchedulesWithTasks(): Promise<ScheduleRow[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('schedules').select(
      `
        id, subject_id, task_id, day_of_week, start_time, duration_minutes, location,
        start_date, end_date,
        tasks ( id, title, type,
          subjects ( id, name, color )
        )
      `.trim(),
    ),
    familyId,
  )
    .order('start_time', { ascending: true })
    .order('day_of_week', { ascending: true })
  if (error) throw error
  return (data ?? []) as unknown as ScheduleRow[]
}

export async function insertSchedule(params: {
  task_id: string
  subject_id: string | null
  day_of_week: Weekday
  start_time: string // "HH:MM"
  duration_minutes: number
  location: string | null
  start_date: string | null // "YYYY-MM-DD"
  end_date: string | null // "YYYY-MM-DD"，null 表示长期
}) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const startFull = params.start_time.includes(':') && params.start_time.split(':').length === 2
    ? `${params.start_time}:00`
    : params.start_time
  const { data, error } = await supabase
    .from('schedules')
    .insert({
      task_id: params.task_id,
      subject_id: params.subject_id ?? null,
      day_of_week: params.day_of_week,
      start_time: startFull,
      duration_minutes: params.duration_minutes,
      location: params.location ?? null,
      start_date: params.start_date || null,
      end_date: params.end_date || null,
      ...familyPatch(familyId),
    })
    .select('id')
    .single()
  if (error) throw error
  return data
}

export async function deleteSchedule(id: string) {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('schedules').delete().eq('id', id)
  if (error) throw error
}

export async function updateSchedule(
  id: string,
  params: {
    day_of_week?: Weekday
    start_time?: string // "HH:MM"
    duration_minutes?: number
    location?: string | null
    subject_id?: string | null
    start_date?: string | null
    end_date?: string | null
  },
) {
  const supabase = await requireSupabase()
  const startFull = params.start_time
    ? params.start_time.includes(':') && params.start_time.split(':').length === 2
      ? `${params.start_time}:00`
      : params.start_time
    : undefined
  const { data, error } = await supabase
    .from('schedules')
    .update({
      day_of_week: params.day_of_week,
      start_time: startFull,
      duration_minutes: params.duration_minutes,
      location: params.location,
      subject_id: params.subject_id,
      start_date: params.start_date,
      end_date: params.end_date,
    })
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

// ──────────────────────────────────────────────────────────────────────────────
// media（上传的课程视频 / 图片）
// ──────────────────────────────────────────────────────────────────────────────

export const MEDIA_BUCKET = 'course-media'

export type MediaRow = {
  id: string
  course_id: string | null
  course_name: string | null
  media_date: string
  file_url: string
  file_type: string | null
  note: string | null
  offline_class: string | null
  uploader_name: string | null
  created_at: string
  /** 协同标记：learned=已带学 / need_review=需重看 / null=未标记 */
  teaching_status: 'learned' | 'need_review' | null
  /** 家长陪伴备注，多端共享 */
  parent_note: string | null
  /** 视频封面图（上传时浏览器端抽帧生成），图片资料为 null */
  thumb_url: string | null
}

const MEDIA_SELECT =
  'id, course_id, course_name, media_date, file_url, file_type, note, offline_class, uploader_name, created_at, teaching_status, parent_note, thumb_url'

/** 全部资料，按关联日期倒序（同一天按上传时间倒序） */
export async function fetchMediaList(): Promise<MediaRow[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(supabase.from('media').select(MEDIA_SELECT), familyId)
    .order('media_date', { ascending: false })
    .order('created_at', { ascending: false })
  if (error) throw error
  return data ?? []
}

/** 按 id 读取单条资料（视频详情页用），不存在返回 null */
export async function fetchMediaById(id: string): Promise<MediaRow | null> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(supabase.from('media').select(MEDIA_SELECT), familyId)
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  return data
}

/** 更新协同标记 / 陪伴备注（媒体详情页家长端用），仅更新传入的字段 */
export async function updateMediaTeaching(
  id: string,
  patch: { teaching_status?: 'learned' | 'need_review' | null; parent_note?: string | null },
) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { error } = await scoped(supabase.from('media').update(patch), familyId).eq('id', id)
  if (error) throw error
}

export async function insertMedia(row: {
  course_id: string | null
  course_name: string | null
  child_name?: string | null
  offline_class: string | null
  media_date: string
  file_url: string
  file_type: string
  note: string | null
  uploader_name: string
  thumb_url?: string | null
}) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await supabase
    .from('media')
    .insert({ ...row, ...familyPatch(familyId) })
    .select('id')
    .single()
  if (error) throw error
  return data
}

export async function deleteMedia(id: string) {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('media').delete().eq('id', id)
  if (error) throw error
}

/**
 * 删除资料对应的云盘文件（视频/图片 + 封面）。
 * - 旧版 Supabase Storage 链接（.../object/public/<bucket>/<path>）：走 Storage API
 * - 新版 Cloudflare R2 链接：调用 /api/r2-delete，由服务端删除文件与封面
 * 纯文本作业（fileUrl 为空）直接返回；文件删除失败只告警，不影响后续删库记录。
 */
export async function deleteMediaAssets(fileUrl: string | null, coverUrl?: string | null) {
  if (!fileUrl) return

  const marker = `/object/public/${MEDIA_BUCKET}/`
  if (fileUrl.includes(marker)) {
    const supabase = await requireSupabase()
    const paths = [fileUrl, coverUrl]
      .filter((u): u is string => Boolean(u && u.includes(marker)))
      .map((u) => decodeURIComponent(u.slice(u.indexOf(marker) + marker.length).split('?')[0]))
    const { error } = await supabase.storage.from(MEDIA_BUCKET).remove(paths)
    if (error) throw error
    return
  }

  try {
    const res = await fetch('/api/r2-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileUrl, coverUrl: coverUrl ?? '' }),
    })
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: string } | null
      throw new Error(data?.error ?? `R2 删除接口返回 HTTP ${res.status}`)
    }
    const data = (await res.json()) as { failed?: { url: string; error: string }[] }
    if (data.failed?.length) {
      console.warn('[media] 部分 R2 文件删除失败（数据库记录仍会删除）:', data.failed)
    }
  } catch (err) {
    // 文件本来就不存在 / 网络异常时不要让删除流程卡死
    console.warn('[media] R2 文件删除失败，仅删除数据库记录:', err)
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// 登录 / 家庭：families + profiles
// ──────────────────────────────────────────────────────────────────────────────

export type { UserRole }

export type ProfileRow = {
  id: string
  family_id: string | null
  role: UserRole
  display_name: string | null
}

/** 当前用户的资料（role / family_id / display_name）；表未建或查询失败时返回 null */
export async function fetchProfile(userId: string): Promise<ProfileRow | null> {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('profiles')
    .select('id, family_id, role, display_name')
    .eq('id', userId)
    .maybeSingle()
  if (error) {
    console.warn('[Auth] 读取 profiles 失败:', error.message)
    return null
  }
  return (data as ProfileRow | null) ?? null
}

/** 新增/更新当前用户的资料，绑定家庭、角色与家庭角色昵称 */
export async function upsertProfile(params: {
  id: string
  family_id: string | null
  role: UserRole
  display_name?: string | null
}): Promise<ProfileRow> {
  const supabase = await requireSupabase()
  const { data, error } = await supabase
    .from('profiles')
    .upsert(params, { onConflict: 'id' })
    .select('id, family_id, role, display_name')
    .maybeSingle()

  // 写入成功但回读被 RLS 拦掉（0 行）时不能用 .single()，否则会误判为失败并中断登录流程
  const noRow = (error as { code?: string } | null)?.code === 'PGRST116'
  if (error && !noRow) throw error
  if (!data) {
    return {
      id: params.id,
      family_id: params.family_id,
      role: params.role,
      display_name: params.display_name ?? null,
    } as ProfileRow
  }
  return data as ProfileRow
}

/** 移除某个家庭成员（删除其 profiles 记录，对应 auth 用户仍存在但无法再访问该家庭） */
export async function deleteProfile(profileId: string): Promise<void> {
  const supabase = await requireSupabase()
  const { error } = await supabase.from('profiles').delete().eq('id', profileId)
  if (error) throw error
}

// ──────────────────────────────────────────────────────────────────────────────
// knowledge_mastery：各学科知识点的掌握度（数学 / 英语 / 思维据此复习薄弱点）
// ──────────────────────────────────────────────────────────────────────────────

export type KnowledgeMasteryRow = {
  knowledge: string
  mastery_level: number
  correct_streak: number
  /** YYYY-MM-DD */
  next_review_date: string
}

/**
 * 某学科全部知识点的掌握记录；还没练过的知识点不会出现在结果里。
 * 表里的列名是 knowledge_point（各学科自定义字符串：点数 / 字母A / 找规律_ABAB …），
 * 这里统一映射成 knowledge 字段给业务层使用。
 */
export async function fetchKnowledgeMastery(subject: string): Promise<KnowledgeMasteryRow[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase
      .from('knowledge_mastery')
      .select('knowledge_point, mastery_level, correct_streak, next_review_date'),
    familyId,
  ).eq('subject', subject)
  if (error) throw error
  return (data ?? []).map((row) => ({
    knowledge: String(row.knowledge_point ?? ''),
    mastery_level: Number(row.mastery_level ?? 0),
    correct_streak: Number(row.correct_streak ?? 0),
    next_review_date: String(row.next_review_date ?? todayStr()),
  }))
}

/**
 * 知识点结果回流：环节首答正确率达标则连击 +1，连对 >= 2 次升一级并延长复习间隔；
 * 未达标则连击归零、等级重置为 1，明天必须再练。
 *
 * 注意：历史表没有 (subject, knowledge_point) 唯一索引，所以不用 upsert，
 * 改为「先查最新一条，再更新 / 插入」，避免依赖数据库约束。
 */
export async function applyKnowledgeResult(
  subject: string,
  knowledge: string,
  firstTryCorrect: boolean,
) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data: rows, error: readError } = await scoped(
    supabase
      .from('knowledge_mastery')
      .select('mastery_level, correct_streak')
      .eq('subject', subject)
      .eq('knowledge_point', knowledge)
      .limit(1),
    familyId,
  )
  if (readError) throw readError
  const existing = rows?.[0]

  const currentLevel = Number(existing?.mastery_level ?? 0)
  const currentStreak = Number(existing?.correct_streak ?? 0)
  const { masteryLevel, correctStreak, intervalDays } = nextMasteryState(
    currentLevel,
    currentStreak,
    firstTryCorrect,
  )

  const patch = {
    mastery_level: masteryLevel,
    correct_streak: correctStreak,
    next_review_date: shiftDate(todayStr(), intervalDays),
    updated_at: new Date().toISOString(),
  }

  if (existing) {
    const { error } = await scoped(
      supabase.from('knowledge_mastery').update(patch),
      familyId,
    )
      .eq('subject', subject)
      .eq('knowledge_point', knowledge)
    if (error) throw error
    return
  }

  const { error } = await supabase.from('knowledge_mastery').insert({
    subject,
    knowledge_point: knowledge,
    ...patch,
    ...familyPatch(familyId),
  })
  if (error) throw error
}

export type FamilyInfo = {
  id: string
  name: string
  invite_code: string
}

/** 当前家庭信息（家庭码分享用） */
export async function fetchCurrentFamily(): Promise<FamilyInfo | null> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return null
  const { data, error } = await supabase
    .from('families')
    .select('id, name, invite_code')
    .eq('id', familyId)
    .maybeSingle()
  if (error) throw error
  return (data as FamilyInfo | null) ?? null
}

export type FamilyMember = {
  id: string
  role: UserRole
  display_name: string | null
  created_at: string
}

/** 当前家庭的全部成员（按 id 去重，同一角色的历史匿名账号只保留最新一条） */
export async function fetchFamilyMembers(): Promise<FamilyMember[]> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  if (!familyId) return []
  const { data, error } = await supabase
    .from('profiles')
    .select('id, role, display_name, created_at')
    .eq('family_id', familyId)
    .order('created_at', { ascending: true })
  if (error) throw error

  // 双重保险：匿名登录每次会生成新的 user id，同一家庭同一角色可能残留多条，
  // 列表里按 id 去重后再按「角色 + 昵称」收敛，只展示最新的一条，避免出现多个「妈妈」。
  const byId = new Map<string, FamilyMember>()
  for (const row of (data ?? []) as FamilyMember[]) {
    if (!byId.has(row.id)) byId.set(row.id, row)
  }
  const byRole = new Map<string, FamilyMember>()
  for (const member of byId.values()) {
    byRole.set(`${member.role}|${member.display_name ?? ''}`, member)
  }
  return Array.from(byRole.values()).sort((a, b) => a.created_at.localeCompare(b.created_at))
}

/** 新家庭默认带上的学科，避免新建后底部 Tab 空白 */
export const DEFAULT_SUBJECTS = [
  { name: '语文', color: 'pink', sort_order: 1 },
  { name: '数学', color: 'orange', sort_order: 2 },
  { name: '英语', color: 'blue', sort_order: 3 },
  { name: '思维', color: 'purple', sort_order: 4 },
  { name: '冒险岛', color: 'cyan', sort_order: 6 },
]

export async function seedDefaultSubjects(familyId: string) {
  const supabase = await requireSupabase()
  const { error } = await supabase
    .from('subjects')
    .insert(DEFAULT_SUBJECTS.map((s) => ({ ...s, family_id: familyId, show_in_tab: true })))
  if (error) throw error
}

/** 用邀请码查家庭；不存在时返回 null */
export async function fetchFamilyByInviteCode(code: string): Promise<{ id: string; name: string } | null> {
  const supabase = await requireSupabase()
  // 走 SECURITY DEFINER 的 RPC：families 表本身只允许读自己家庭，
  // 否则等于把全站邀请码对外开放
  const { data, error } = await supabase.rpc('find_family_by_invite_code', { code })
  if (error) throw error
  const row = Array.isArray(data) ? data[0] : data
  return row ? { id: row.id, name: row.name } : null
}

// ──────────────────────────────────────────────────────────────────────────────
// 临时任务（weekly_templates.specific_date）
// ──────────────────────────────────────────────────────────────────────────────

/** 把已有任务挂到某一天（只对这一天生效；重复添加自动跳过） */
export async function addTempTasksToDay(taskIds: string[], taskDate: string, stars = 1) {
  if (taskIds.length === 0) return
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('weekly_templates').select('task_id').eq('specific_date', taskDate),
    familyId,
  )
  if (error) throw error
  const existing = new Set((data ?? []).map((r) => r.task_id as string | null))
  const rows = taskIds
    .filter((taskId) => !existing.has(taskId))
    .map((taskId) => ({
      task_id: taskId,
      day_of_week: isoDayOfWeek(taskDate),
      specific_date: taskDate,
      stars,
      ...familyPatch(familyId),
    }))
  if (rows.length === 0) return
  const { error: insertError } = await supabase.from('weekly_templates').insert(rows)
  if (insertError) throw insertError
}

/** 自定义临时任务：先建 tasks 记录，再挂到这一天 */
export async function createTempTaskForDay(params: {
  subject_id: string
  title: string
  type?: 'online' | 'offline'
  stars?: number
  task_date: string
}) {
  const created = await insertTask({
    subject_id: params.subject_id,
    title: params.title,
    type: params.type ?? 'offline',
    format: 'self',
  })
  await addTempTasksToDay([created.id], params.task_date, params.stars ?? 1)
  return created.id
}

/** 生成 uuid：非 https 环境（如局域网 http://192.168.x.x:3000）下 crypto.randomUUID 不可用 */
function safeUuid(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID()
  const bytes = new Uint8Array(16)
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** 新建家庭，返回 family_id */
export async function insertFamily(params: { name: string; invite_code: string }): Promise<{ id: string }> {
  const supabase = await requireSupabase()
  // id 由客户端生成：插入后再 .select() 取 id 会走 families 的读策略，
  // 而建家庭的那一刻用户还没有 profile，读不到刚插入的行会被 RLS 拦截
  const id = safeUuid()
  const { error } = await supabase.from('families').insert({ id, ...params })
  if (error) throw error
  return { id }
}

// ──────────────────────────────────────────────────────────────────────────────
// AI 生成内容缓存：daily_contents
// ──────────────────────────────────────────────────────────────────────────────

/** 读取某天某类型的 AI 内容缓存（如 type='literacy_story'），无缓存返回 null */
export async function fetchDailyContent(type: string, date: string): Promise<string | null> {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { data, error } = await scoped(
    supabase.from('daily_contents').select('content'),
    familyId,
  )
    .eq('type', type)
    .eq('date', date)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw error
  return (data?.content as string | undefined) ?? null
}

/** 写入 AI 内容缓存（同一天同类型可多条，读取时取最新） */
export async function saveDailyContent(type: string, date: string, content: string) {
  const supabase = await requireSupabase()
  const familyId = await resolveFamilyId()
  const { error } = await supabase
    .from('daily_contents')
    .insert({ type, date, content, ...familyPatch(familyId) })
  if (error) throw error
}
