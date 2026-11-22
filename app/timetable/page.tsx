import type { Metadata } from 'next'
import { TimetableGrid } from './timetable-grid'

export const metadata: Metadata = { title: '周课表' }

/**
 * 课表数据在客户端拉取（与设置页「课表设置」同一路径）：
 * 服务端渲染时访问 Supabase 可能因网络问题失败，导致页面误显示为空。
 */
export default function TimetablePage() {
  return <TimetableGrid />
}
