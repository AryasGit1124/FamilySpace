-- ============================================================
-- 账单原始层去重：同一笔交易只保留一份，后导入的覆盖先导入的
-- 用法：Supabase Dashboard → SQL Editor → 粘贴执行；可重复执行
--
-- 背景：bill_ods 原先没有唯一约束，同一份账单被不同家庭成员各导一次时
--       会生成两个批次、两套 ods_id，统计随之翻倍。
-- 做法：按 (family_id, trade_no) 建唯一索引，前端导入改为 upsert。
-- 顺序：本脚本必须在部署新版前端之前执行（否则前端 upsert 会报 42P10）。
-- ============================================================

-- 0. 空字符串统一成 NULL：唯一索引对 NULL 不做约束，无单号的行（如部分微信红包）
--    可以共存；空串则会互相冲突。
update public.bill_ods
   set trade_no = null
 where coalesce(trade_no, '') = '';

-- 1. 预览：将被删除的重复行（保留每组 created_at 最新的一条，即后导入的那份）
--    先单独执行这段确认影响范围，再执行第 2 步
-- select o.family_id, o.trade_no, count(*) as 重复条数,
--        round(sum(o.amount), 2) as 涉及金额,
--        string_agg(distinct coalesce(o.creator_name, ''), ' / ') as 导入人,
--        string_agg(distinct o.batch_id, ' / ') as 批次
--   from public.bill_ods o
--  where o.trade_no is not null
--  group by o.family_id, o.trade_no
-- having count(*) > 1
--  order by 重复条数 desc, 涉及金额 desc;

-- 2. 删除重复：odw / drop / ods 三张表一起清
do $$
declare
  v_dup_ids uuid[];
  v_count int;
begin
  select array_agg(id) into v_dup_ids
  from (
    select id,
           row_number() over (
             partition by family_id, trade_no
             order by created_at desc, id desc
           ) as rn
      from public.bill_ods
     where trade_no is not null
  ) t
  where rn > 1;

  if v_dup_ids is null then
    raise notice '没有重复交易，跳过清理';
    return;
  end if;

  v_count := array_length(v_dup_ids, 1);
  raise notice '发现 % 条重复原始记录，开始清理', v_count;

  delete from public.bill_dwd      where ods_id = any (v_dup_ids);
  delete from public.bill_dwd_drop where ods_id = any (v_dup_ids);
  delete from public.bill_ods      where id = any (v_dup_ids);

  raise notice '已删除 % 条重复原始记录及其派生数据', v_count;
end $$;

-- 3. 唯一索引：同一家庭内同一交易单号只允许一行
--    之后前端 upsert(onConflict: family_id,trade_no) 会覆盖旧记录而不是新增
create unique index if not exists bill_ods_family_trade_no_uniq
  on public.bill_ods (family_id, trade_no);

notify pgrst, 'reload schema';
