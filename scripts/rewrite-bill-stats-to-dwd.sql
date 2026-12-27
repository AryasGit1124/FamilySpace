-- ============================================================
-- 账单统计统一口径：全部基于清洗后的 bill_dwd（净额 / 有效行）
--
-- 背景：旧版 get_bill_stats / get_bill_years / get_bill_creators 读 bill_ods
--   原始层，包含被清洗剔除的行（失败、已关闭、退款行、零额），且用原额
--   amount 不扣退款；而明细列表读 bill_dwd（净额、有效行）。两套口径并存
--   导致日历合计与明细加总对不上、一级合计 ≠ Σ二级。
--
-- 本脚本：
--   1. 把 get_bill_stats / get_bill_years / get_bill_creators /
--      get_bill_monthly_summary / get_bill_category_summary 全部改为读 bill_dwd
--   2. 新增 get_bill_category_breakdown：按一级 / 二级分类钻取汇总
--
-- 口径约定（与前端统计、明细列表完全一致）：
--   * 金额用 bill_dwd.net_amount（已扣退款）
--   * 支出 = transaction_nature <> 'income'（含 expense/transfer/investment/other）
--   * 收入 = transaction_nature = 'income'
--   * bill_dwd.trade_time 是 timestamptz，统一用
--     (trade_time at time zone 'Asia/Shanghai') 取北京时间再截年月，
--     与前端按日期筛选的口径一致
--   * 分类有两种存法：
--       - 规则命中：category_id = 一级，subcategory_id = 二级
--       - 手工分类：category_id = 具体分类（可能是一级也可能是二级），subcategory_id = 空
--     因此"最具体分类"统一取 effective_id = coalesce(subcategory_id, category_id)
--   * 先用递归 CTE 把 effective_id 回溯到顶级祖先 root_id，一级视图按 root_id 分组
--   * 无分类的行（category_id 为空）归入一级分类「其他」
--   * 收入不做分类细分，全部强制归入「其他」
--
-- 用法：Supabase Dashboard → SQL Editor → 粘贴执行；可重复执行（幂等）
-- 依赖：public.current_family_id()（create-bill-ods.sql 已创建）
-- ============================================================

grant select on public.bill_dwd to authenticated;
grant select on public.bill_categories to authenticated;

-- ------------------------------------------------------------
-- 1. 通用时间桶聚合（按日 / 月 / 年）—— 日历视图用
-- ------------------------------------------------------------
drop function if exists public.get_bill_stats(uuid, int, text, uuid[], text, numeric, numeric, boolean);
drop function if exists public.get_bill_stats(uuid, int, int, text, uuid[], text, numeric, numeric, boolean);
drop function if exists public.get_bill_stats(uuid, int, int, text, uuid[], text[], numeric, numeric, boolean);

create or replace function public.get_bill_stats(
    p_family_id uuid,
    p_year int default null,
    p_month int default null,            -- null = 全年
    p_granularity text default 'month',  -- day / month / year
    p_category_ids uuid[] default null,  -- null = 全部分类（前端展开后的子树 ids）
    p_creators text[] default null,      -- null / 空数组 = 全部登记人；多选按 IN 过滤
    p_min_amount numeric default null,
    p_max_amount numeric default null,
    p_exclude_zero boolean default false
) returns table (
    bucket text,
    total_expense numeric,
    total_income numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    case p_granularity
      when 'day' then to_char(b.trade_time at time zone 'Asia/Shanghai', 'YYYY-MM-DD')
      when 'year' then to_char(b.trade_time at time zone 'Asia/Shanghai', 'YYYY')
      else to_char(b.trade_time at time zone 'Asia/Shanghai', 'YYYY-MM')
    end as bucket,
    coalesce(sum(case when coalesce(b.transaction_nature, '') <> 'income'
                      then b.net_amount else 0 end), 0) as total_expense,
    coalesce(sum(case when b.transaction_nature = 'income'
                      then b.net_amount else 0 end), 0) as total_income
  from public.bill_dwd b
  where b.family_id = p_family_id
    and p_family_id = public.current_family_id()
    and b.trade_time is not null
    and (p_year is null
         or extract(year from b.trade_time at time zone 'Asia/Shanghai') = p_year)
    and (p_month is null
         or extract(month from b.trade_time at time zone 'Asia/Shanghai') = p_month)
    and (p_category_ids is null
         or b.category_id = any (p_category_ids)
         or b.subcategory_id = any (p_category_ids))
    and (p_creators is null or cardinality(p_creators) = 0 or b.creator_name = any (p_creators))
    and (p_min_amount is null or coalesce(b.net_amount, 0) >= p_min_amount)
    and (p_max_amount is null or coalesce(b.net_amount, 0) <= p_max_amount)
    and (not p_exclude_zero or coalesce(b.net_amount, 0) <> 0)
  group by 1
  order by 1;
$$;

grant execute on function public.get_bill_stats(uuid, int, int, text, uuid[], text[], numeric, numeric, boolean) to authenticated;

-- ------------------------------------------------------------
-- 2. 可选年份（下拉用）
-- ------------------------------------------------------------
drop function if exists public.get_bill_years(uuid);

create or replace function public.get_bill_years(p_family_id uuid)
returns table (year_str text)
language sql
stable
security invoker
set search_path = public
as $$
  select distinct to_char(b.trade_time at time zone 'Asia/Shanghai', 'YYYY') as year_str
  from public.bill_dwd b
  where b.family_id = p_family_id
    and p_family_id = public.current_family_id()
    and b.trade_time is not null
  order by 1 desc;
$$;

grant execute on function public.get_bill_years(uuid) to authenticated;

-- ------------------------------------------------------------
-- 3. 可选登记人（下拉用）
-- ------------------------------------------------------------
drop function if exists public.get_bill_creators(uuid);

create or replace function public.get_bill_creators(p_family_id uuid)
returns table (creator text)
language sql
stable
security invoker
set search_path = public
as $$
  select distinct b.creator_name as creator
  from public.bill_dwd b
  where b.family_id = p_family_id
    and p_family_id = public.current_family_id()
    and coalesce(b.creator_name, '') <> ''
  order by 1;
$$;

grant execute on function public.get_bill_creators(uuid) to authenticated;

-- ------------------------------------------------------------
-- 4. 每月收支汇总（旧接口，保留兼容；读 bill_dwd）
-- ------------------------------------------------------------
drop function if exists public.get_bill_monthly_summary(uuid, int);

create or replace function public.get_bill_monthly_summary(
    p_family_id uuid,
    p_year int
) returns table (
    month_str text,
    total_expense numeric,
    total_income numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    to_char(b.trade_time at time zone 'Asia/Shanghai', 'YYYY-MM') as month_str,
    coalesce(sum(case when coalesce(b.transaction_nature, '') <> 'income'
                      then b.net_amount else 0 end), 0) as total_expense,
    coalesce(sum(case when b.transaction_nature = 'income'
                      then b.net_amount else 0 end), 0) as total_income
  from public.bill_dwd b
  where b.family_id = p_family_id
    and p_family_id = public.current_family_id()
    and b.trade_time is not null
    and extract(year from b.trade_time at time zone 'Asia/Shanghai') = p_year
    and coalesce(b.net_amount, 0) <> 0
  group by 1
  order by 1 desc;
$$;

grant execute on function public.get_bill_monthly_summary(uuid, int) to authenticated;

-- ------------------------------------------------------------
-- 5. 支出分类聚合（饼图用；读 bill_dwd，按最具体分类分组）
-- ------------------------------------------------------------
drop function if exists public.get_bill_category_summary(uuid, int, uuid[], text, numeric, numeric, boolean);
drop function if exists public.get_bill_category_summary(uuid, int, int, uuid[], text, numeric, numeric);
drop function if exists public.get_bill_category_summary(uuid, int, int, uuid[], text, numeric, numeric, boolean);
drop function if exists public.get_bill_category_summary(uuid, int, int, uuid[], text[], numeric, numeric, boolean);

create or replace function public.get_bill_category_summary(
    p_family_id uuid,
    p_year int default null,
    p_month int default null,
    p_category_ids uuid[] default null,
    p_creators text[] default null,
    p_min_amount numeric default null,
    p_max_amount numeric default null,
    p_exclude_zero boolean default false
) returns table (
    category_id uuid,
    total_expense numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    coalesce(b.subcategory_id, b.category_id) as category_id,
    coalesce(sum(b.net_amount), 0) as total_expense
  from public.bill_dwd b
  where b.family_id = p_family_id
    and p_family_id = public.current_family_id()
    and b.trade_time is not null
    and coalesce(b.transaction_nature, '') <> 'income'
    and (p_year is null
         or extract(year from b.trade_time at time zone 'Asia/Shanghai') = p_year)
    and (p_month is null
         or extract(month from b.trade_time at time zone 'Asia/Shanghai') = p_month)
    and (p_category_ids is null
         or b.category_id = any (p_category_ids)
         or b.subcategory_id = any (p_category_ids))
    and (p_creators is null or cardinality(p_creators) = 0 or b.creator_name = any (p_creators))
    and (p_min_amount is null or coalesce(b.net_amount, 0) >= p_min_amount)
    and (p_max_amount is null or coalesce(b.net_amount, 0) <= p_max_amount)
    and (not p_exclude_zero or coalesce(b.net_amount, 0) <> 0)
  group by 1;
$$;

grant execute on function public.get_bill_category_summary(uuid, int, int, uuid[], text[], numeric, numeric, boolean) to authenticated;

-- ------------------------------------------------------------
-- 6. 分类钻取汇总：一级 → 二级（统计页「分类统计」Tab 用）
--
--    p_top_id 为 null：列出所有一级分类的合计
--    p_top_id 有值  ：列出该一级分类下各二级分类的合计
--                     （直接记在该一级、未细分的行会以该一级 id 出现）
--
--    bill_dwd 的分类可能记在 category_id（一级）也可能记在 category_id（二级），
--    二级的也可能记在 subcategory_id，所以统一用
--      effective_id = coalesce(subcategory_id, category_id)
--    再把 effective_id 沿 bill_categories.parent_id 回溯到顶级祖先 root_id：
--      * 一级视图：按 root_id 分组
--      * 二级视图：只取 root_id = p_top_id 的行，按 effective_id 分组
--    无分类 / 收入的行归入一级分类「其他」。
--    这样 Σ一级支出 = Σ二级 = Σ明细，三层严格对齐。
--
--    expense_count / income_count 是分方向笔数：明细列表只取一个方向，
--    前端截断提示要用对应方向的笔数，用双向的 bill_count 会算错。
-- ------------------------------------------------------------
drop function if exists public.get_bill_category_breakdown(uuid, int, int, text, uuid);
drop function if exists public.get_bill_category_breakdown(uuid, int, int, text, uuid, numeric, numeric);
drop function if exists public.get_bill_category_breakdown(uuid, int, int, text[], uuid, numeric, numeric);

create or replace function public.get_bill_category_breakdown(
    p_family_id uuid,
    p_year int default null,
    p_month int default null,
    p_creators text[] default null,
    p_top_id uuid default null,
    p_min_amount numeric default null,
    p_max_amount numeric default null
) returns table (
    category_id uuid,
    is_top boolean,
    total_expense numeric,
    total_income numeric,
    bill_count bigint,
    expense_count bigint,
    income_count bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  with recursive cat_tree as (
    select c.id, c.id as root_id
    from public.bill_categories c
    where c.parent_id is null
    union all
    select c.id, ct.root_id
    from public.bill_categories c
    join cat_tree ct on ct.id = c.parent_id
  ),
  other_root as (
    select c.id
    from public.bill_categories c
    where c.parent_id is null and c.name = '其他'
    limit 1
  ),
  base as (
    select
      d.net_amount,
      d.transaction_nature,
      -- 一级视图分组键：收入 / 无分类都落到「其他」
      case
        when d.transaction_nature = 'income' then (select id from other_root)
        else coalesce(ct.root_id, d.category_id, (select id from other_root))
      end as root_id,
      -- 二级视图分组键：收入 / 无分类都落到「其他」
      case
        when d.transaction_nature = 'income' then (select id from other_root)
        else coalesce(d.subcategory_id, d.category_id, (select id from other_root))
      end as effective_id
    from public.bill_dwd d
    left join cat_tree ct on ct.id = coalesce(d.subcategory_id, d.category_id)
    where d.family_id = p_family_id
      and p_family_id = public.current_family_id()
      and d.trade_time is not null
      and (p_year is null
           or extract(year from d.trade_time at time zone 'Asia/Shanghai') = p_year)
      and (p_month is null
           or extract(month from d.trade_time at time zone 'Asia/Shanghai') = p_month)
      and (p_creators is null or cardinality(p_creators) = 0 or d.creator_name = any (p_creators))
      and (p_min_amount is null or coalesce(d.net_amount, 0) >= p_min_amount)
      and (p_max_amount is null or coalesce(d.net_amount, 0) <= p_max_amount)
  )
  select
    case when p_top_id is null then b.root_id else b.effective_id end as category_id,
    (p_top_id is null) as is_top,
    coalesce(sum(case when coalesce(b.transaction_nature, '') <> 'income'
                      then b.net_amount else 0 end), 0) as total_expense,
    coalesce(sum(case when b.transaction_nature = 'income'
                      then b.net_amount else 0 end), 0) as total_income,
    count(*) as bill_count,
    count(*) filter (where coalesce(b.transaction_nature, '') <> 'income') as expense_count,
    count(*) filter (where b.transaction_nature = 'income') as income_count
  from base b
  where b.root_id is not null
    and (p_top_id is null or b.root_id = p_top_id)
  group by 1, 2
  order by 3 desc;
$$;

grant execute on function public.get_bill_category_breakdown(uuid, int, int, text[], uuid, numeric, numeric) to authenticated;

notify pgrst, 'reload schema';
