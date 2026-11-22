-- ============================================================
-- 一键应用规则：在数据库内完成「匹配 + 写回」，前端零遍历
-- 用法：Supabase Dashboard → SQL Editor → 粘贴执行；可重复执行
-- 依赖：public.current_family_id()、public.bill_dwd、
--       public.bill_category_rules、public.bill_categories
--
-- 规则模型（新表结构）：
--   * 每个字段都是「可空 = 不限制」
--   * source / direction 为空表示不限来源 / 收支
--   * amount_min / amount_max 按净额绝对值比较
--   * trade_type/counterparty/commodity/pay_method_pattern 支持逗号分隔多个关键词，
--     同一字段内「任一关键词命中」即可（忽略大小写、按包含匹配）
--   * match_type = all（默认，全部字段都满足）/ any（任一字段满足）
--   * priority 越小越先命中；同优先级时二级分类优先
--   * 收支方向优先读 transaction_nature（income / expense），为空时回退 direction
--   * 命中 → 写 category_id（一级）+ subcategory_id（二级），category_source = 'rule'
--   * 手动改过分类（category_source = manual）的账单不会被覆盖
--   * 之前由规则写入、现在不再命中的账单会被清空分类
-- ============================================================

-- 关键词匹配：pattern 为空 → 命中；否则按 , ， 、 | ; ； 拆词，任一包含即命中
create or replace function public.bill_pattern_match(p_value text, p_pattern text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when coalesce(btrim(p_pattern), '') = '' then true
    else exists (
      select 1
      from unnest(regexp_split_to_array(btrim(p_pattern), '\s*[,，、|;；]\s*')) as kw(word)
      where btrim(word) <> ''
        and coalesce(p_value, '') ilike ('%' || btrim(word) || '%')
    )
  end;
$$;

-- 规则的收支方向匹配（兼容中英文，空 = 不限，「不计收支」不算支出/收入）
create or replace function public.bill_rule_direction_match(p_rule text, p_direction text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when coalesce(btrim(p_rule), '') = '' then true
    when coalesce(p_direction, '') like '%不计%' then false
    when lower(btrim(p_rule)) in ('expense', 'out', 'debit', '支出', '支') then
      (coalesce(p_direction, '') like '%支%'
       or lower(coalesce(p_direction, '')) in ('expense', 'out', 'debit', 'payment'))
    when lower(btrim(p_rule)) in ('income', 'in', 'credit', '收入', '收') then
      (coalesce(p_direction, '') like '%收%'
       or lower(coalesce(p_direction, '')) in ('income', 'in', 'credit', 'refund'))
    else true
  end;
$$;

drop function if exists public.apply_category_rules(uuid);

-- 说明：旧实现按「账单 × 规则」逐对调用 bill_pattern_match（每次都会做正则拆词），
-- 1.5 万条账单 × 130 条规则 ≈ 200 万对、800 万次函数调用，很容易触发语句超时。
-- 这里改为集合式匹配：规则关键词先拆成一张小表，再与账单做一次连接，
-- 大表之间不再有任何逐行函数调用。
create or replace function public.apply_category_rules(p_family_id uuid)
returns integer
language plpgsql
security invoker
set search_path = public
-- 前端经 PostgREST 调用时默认有 8s 语句超时，这里单独放宽到 60s
set statement_timeout = '60s'
as $$
declare
  v_count integer := 0;
begin
  if p_family_id is null or p_family_id <> public.current_family_id() then
    raise exception '无权操作其他家庭的账单';
  end if;

  with rule_base as (
    select
      r.id,
      r.priority,
      r.category_id,
      r.amount_min,
      r.amount_max,
      btrim(coalesce(r.source, '')) as source,
      btrim(coalesce(r.direction, '')) as direction,
      lower(coalesce(r.match_type, 'all')) in ('any', 'or', '任一', '任意', '满足任一') as match_any,
      btrim(coalesce(r.trade_type_pattern, '')) as trade_type_pattern,
      btrim(coalesce(r.counterparty_pattern, '')) as counterparty_pattern,
      btrim(coalesce(r.commodity_pattern, '')) as commodity_pattern,
      btrim(coalesce(r.pay_method_pattern, '')) as pay_method_pattern
    from public.bill_category_rules r
    where r.family_id = p_family_id
      and r.enabled
  ),
  rule_all as (
    select
      rb.*,
      (rb.trade_type_pattern = '' and rb.counterparty_pattern = ''
       and rb.commodity_pattern = '' and rb.pay_method_pattern = '') as no_pattern,
      (rb.trade_type_pattern = '' or rb.counterparty_pattern = ''
       or rb.commodity_pattern = '' or rb.pay_method_pattern = '') as has_empty_pattern
    from rule_base rb
  ),
  -- 每条规则的关键词拆成「规则 + 字段 + 关键词」的小表（约几百行）
  rule_kw as (
    select rb.id as rule_id, 'trade_type'::text as field, btrim(word) as keyword
    from rule_all rb, unnest(regexp_split_to_array(rb.trade_type_pattern, '\s*[,，、|;；]\s*')) as kw(word)
    where rb.trade_type_pattern <> ''
    union all
    select rb.id, 'counterparty', btrim(word)
    from rule_all rb, unnest(regexp_split_to_array(rb.counterparty_pattern, '\s*[,，、|;；]\s*')) as kw(word)
    where rb.counterparty_pattern <> ''
    union all
    select rb.id, 'commodity', btrim(word)
    from rule_all rb, unnest(regexp_split_to_array(rb.commodity_pattern, '\s*[,，、|;；]\s*')) as kw(word)
    where rb.commodity_pattern <> ''
    union all
    select rb.id, 'pay_method', btrim(word)
    from rule_all rb, unnest(regexp_split_to_array(rb.pay_method_pattern, '\s*[,，、|;；]\s*')) as kw(word)
    where rb.pay_method_pattern <> ''
  ),
  bill_base as (
    select
      d.id,
      d.source,
      coalesce(d.trade_type, '') as trade_type,
      coalesce(d.counterparty, '') as counterparty,
      coalesce(d.commodity, '') as commodity,
      coalesce(d.pay_method, '') as pay_method,
      coalesce(nullif(btrim(d.transaction_nature), ''), d.direction) as direction,
      abs(coalesce(d.net_amount, 0)) as amount
    from public.bill_dwd d
    where d.family_id = p_family_id
      -- 手动改过分类的账单不覆盖
      and lower(coalesce(d.category_source, '')) not in ('manual', 'user', '人工', '手动')
  ),
  -- 账单命中的关键词：只输出真正命中的组合，量级远小于「账单 × 规则」
  kw_hit as (
    select
      b.id as bill_id,
      k.rule_id,
      bool_or(k.field = 'trade_type') as trade_type_hit,
      bool_or(k.field = 'counterparty') as counterparty_hit,
      bool_or(k.field = 'commodity') as commodity_hit,
      bool_or(k.field = 'pay_method') as pay_method_hit
    from bill_base b
    join rule_kw k
      on (k.field = 'trade_type'   and b.trade_type   ilike '%' || k.keyword || '%')
      or (k.field = 'counterparty' and b.counterparty ilike '%' || k.keyword || '%')
      or (k.field = 'commodity'    and b.commodity    ilike '%' || k.keyword || '%')
      or (k.field = 'pay_method'   and b.pay_method   ilike '%' || k.keyword || '%')
    group by b.id, k.rule_id
  ),
  -- 有命中关键词的「账单 × 规则」：直接从命中结果出发，不再枚举全部组合
  matched_candidate as (
    select
      b.id as bill_id,
      rb.id as rule_id,
      rb.category_id,
      rb.priority,
      c.parent_id
    from kw_hit kh
    join bill_base b on b.id = kh.bill_id
    join rule_all rb on rb.id = kh.rule_id
    join public.bill_categories c on c.id = rb.category_id
    where not (rb.no_pattern or (rb.match_any and rb.has_empty_pattern))
      and (rb.source = '' or rb.source = b.source)
      and (rb.amount_min is null or b.amount >= rb.amount_min)
      and (rb.amount_max is null or b.amount <= rb.amount_max)
      and (
        rb.direction = ''
        or (
          coalesce(b.direction, '') not like '%不计%'
          and case
            when lower(rb.direction) in ('expense', 'out', 'debit', '支出', '支') then
              coalesce(b.direction, '') like '%支%'
              or lower(coalesce(b.direction, '')) in ('expense', 'out', 'debit', 'payment')
            when lower(rb.direction) in ('income', 'in', 'credit', '收入', '收') then
              coalesce(b.direction, '') like '%收%'
              or lower(coalesce(b.direction, '')) in ('income', 'in', 'credit', 'refund')
            else true
          end
        )
      )
      and (
        rb.match_any
        or (
          (rb.trade_type_pattern = '' or kh.trade_type_hit)
          and (rb.counterparty_pattern = '' or kh.counterparty_hit)
          and (rb.commodity_pattern = '' or kh.commodity_hit)
          and (rb.pay_method_pattern = '' or kh.pay_method_hit)
        )
      )
  ),
  -- 没有有效关键词约束的规则（全部为空，或 any 模式下有空字段）：只按来源 / 方向 / 金额匹配
  plain_candidate as (
    select
      b.id as bill_id,
      rb.id as rule_id,
      rb.category_id,
      rb.priority,
      c.parent_id
    from bill_base b
    join rule_all rb
      on (rb.no_pattern or (rb.match_any and rb.has_empty_pattern))
     and (rb.source = '' or rb.source = b.source)
     and (rb.amount_min is null or b.amount >= rb.amount_min)
     and (rb.amount_max is null or b.amount <= rb.amount_max)
     and (
       rb.direction = ''
       or (
         coalesce(b.direction, '') not like '%不计%'
         and case
           when lower(rb.direction) in ('expense', 'out', 'debit', '支出', '支') then
             coalesce(b.direction, '') like '%支%'
             or lower(coalesce(b.direction, '')) in ('expense', 'out', 'debit', 'payment')
           when lower(rb.direction) in ('income', 'in', 'credit', '收入', '收') then
             coalesce(b.direction, '') like '%收%'
             or lower(coalesce(b.direction, '')) in ('income', 'in', 'credit', 'refund')
           else true
         end
       )
     )
    join public.bill_categories c on c.id = rb.category_id
  ),
  candidate as (
    select * from matched_candidate
    union all
    select * from plain_candidate
  ),
  picked as (
    select bill_id, category_id, parent_id, rule_id
    from (
      select
        bill_id, category_id, parent_id, rule_id,
        row_number() over (
          partition by bill_id
          order by
            priority asc,
            case when parent_id is null then 0 else 1 end desc,
            rule_id
        ) as rn
      from candidate
    ) ranked
    where rn = 1
  ),
  changed as (
    update public.bill_dwd d
       set category_id = coalesce(p.parent_id, p.category_id),
           subcategory_id = case when p.parent_id is null then null else p.category_id end,
           matched_rule_id = p.rule_id,
           category_source = 'rule',
           needs_review = false
      from picked p
     where d.id = p.bill_id
       and (
         d.category_id is distinct from coalesce(p.parent_id, p.category_id)
         or d.subcategory_id is distinct from
            (case when p.parent_id is null then null else p.category_id end)
       )
    returning 1
  ),
  cleared as (
    update public.bill_dwd d
       set category_id = null,
           subcategory_id = null,
           matched_rule_id = null,
           category_source = null
     where d.family_id = p_family_id
       and lower(coalesce(d.category_source, '')) = 'rule'
       and not exists (select 1 from picked p where p.bill_id = d.id)
    returning 1
  )
  select (select count(*) from changed) + (select count(*) from cleared)
    into v_count;

  return v_count;
end;
$$;

grant execute on function public.apply_category_rules(uuid) to authenticated;

notify pgrst, 'reload schema';
