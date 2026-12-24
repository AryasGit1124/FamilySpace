-- 课表生命周期：开课日期 / 结课日期
-- 在 Supabase SQL Editor 中执行本文件即可（幂等，可重复执行）。

alter table public.schedules add column if not exists start_date date;
alter table public.schedules add column if not exists end_date date;

comment on column public.schedules.start_date is '开课日期；为空视为长期有效（兼容历史数据）';
comment on column public.schedules.end_date is '结课日期；为空视为长期有效';
