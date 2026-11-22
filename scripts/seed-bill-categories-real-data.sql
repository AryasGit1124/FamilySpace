-- ============================================================
-- 按真实账单（15,909 条）精简分类树 + 批量生成归类规则
-- 数据来源：bill_ods_rows 导出（支付宝 12,142 / 微信 3,767）
-- 结构：8 个一级分类 + 26 个二级分类 + 约 130 条规则
-- 用法：Supabase Dashboard → SQL Editor → 整段执行（可重复执行）
--
-- ⚠️ 这是「重建式」脚本：会清空现有分类、规则，并把账单上的分类标记全部清空，
--    再由规则重新归类（手动分类也会被清空）。需要保留请先备份：
--    create table bill_dwd_cat_backup as
--      select id, category_id, subcategory_id, category_source, matched_rule_id from public.bill_dwd;
-- ============================================================

-- 1) 清空旧分类（先断开账单引用，避免外键报错）
update public.bill_dwd
   set category_id = null,
       subcategory_id = null,
       matched_rule_id = null,
       category_source = 'uncategorized';

delete from public.bill_category_rules;
delete from public.bill_categories;

-- 2) 确定性 UUID：同一家庭 + 同级同名 → 同一个 id，保证重复执行不产生重复分类
create or replace function pg_temp.cat_id(p_family uuid, p_parent text, p_name text)
returns uuid
language sql
immutable
as $$
  select md5('billcat:' || p_family::text || ':' || coalesce(p_parent, '') || ':' || p_name)::uuid
$$;

-- 3) 分类树：8 个一级 / 25 个二级
with fam as (
  select id from public.families order by created_at asc limit 1
),
tree(parent, name, icon, sort_order) as (
  values
    -- 餐饮食品
    (null,        '餐饮食品', '🍔', 10),
    ('餐饮食品',  '外卖快餐', '🥡', 1),
    ('餐饮食品',  '生鲜买菜', '🥬', 2),
    ('餐饮食品',  '零食饮料', '🥤', 3),
    ('餐饮食品',  '餐厅堂食', '🍽️', 4),
    -- 购物消费
    (null,        '购物消费', '🛍️', 20),
    ('购物消费',  '网购平台', '📦', 1),
    ('购物消费',  '超市便利', '🏪', 2),
    ('购物消费',  '服饰美妆', '👗', 3),
    ('购物消费',  '数码电器', '💻', 4),
    ('购物消费',  '家居用品', '🪑', 5),
    -- 生活服务
    (null,        '生活服务', '🏠', 30),
    ('生活服务',  '快递物流', '📮', 1),
    ('生活服务',  '水电燃气', '💡', 2),
    ('生活服务',  '话费流量', '📶', 3),
    -- 交通出行
    (null,        '交通出行', '🚗', 40),
    ('交通出行',  '打车公交', '🚕', 1),
    ('交通出行',  '火车机票', '✈️', 2),
    ('交通出行',  '养车充电', '⛽', 3),
    -- 教育医疗
    (null,        '教育医疗', '💊', 50),
    ('教育医疗',  '学费', '🏫', 1),
    ('教育医疗',  '培训费', '🎓', 2),
    ('教育医疗',  '书籍文具', '✏️', 3),
    ('教育医疗',  '看病买药', '🏥', 4),
    ('教育医疗',  '母婴用品', '🍼', 5),
    -- 休闲人情
    (null,        '休闲人情', '🎉', 60),
    ('休闲人情',  '酒店旅行', '🏨', 1),
    ('休闲人情',  '影音运动', '🎟️', 2),
    ('休闲人情',  '宠物用品', '🐾', 3),
    ('休闲人情',  '红包转账', '🧧', 4),
    -- 金融保险
    (null,        '金融保险', '💰', 70),
    ('金融保险',  '投资理财', '📈', 1),
    ('金融保险',  '保险保障', '🛡️', 2),
    -- 其他
    (null,        '其他', '📦', 80)
)
insert into public.bill_categories
  (id, family_id, parent_id, name, category_type, sort_order, icon)
select
  pg_temp.cat_id(f.id, t.parent, t.name),
  f.id,
  case when t.parent is null then null else pg_temp.cat_id(f.id, null, t.parent) end,
  t.name,
  'expense',
  t.sort_order,
  t.icon
from fam f, tree t
on conflict (id) do update
  set name = excluded.name,
      icon = excluded.icon,
      parent_id = excluded.parent_id,
      sort_order = excluded.sort_order;

-- 4) 规则：priority 越小越优先（商户关键词在前，交易类型兜底在后）
with fam as (
  select id from public.families order by created_at asc limit 1
),
r(rule_name, priority, direction, trade_type_pattern, counterparty_pattern, commodity_pattern, parent, child) as (
  values
  -- ── 餐饮：外卖 / 快餐 / 茶饮 ────────────────────────────────
  ('淘宝闪购外卖',        10, '支出', null, '淘宝闪购',        null, '餐饮食品', '外卖快餐'),
  ('饿了么外卖',          10, '支出', null, '饿了么',          null, '餐饮食品', '外卖快餐'),
  ('美团外卖',            12, '支出', null, '美团',            null, '餐饮食品', '外卖快餐'),
  ('肯德基',              20, '支出', null, '肯德基',          null, '餐饮食品', '外卖快餐'),
  ('麦当劳',              20, '支出', null, '麦当劳',          null, '餐饮食品', '外卖快餐'),
  ('瑞幸咖啡',            20, '支出', null, 'luckin',          null, '餐饮食品', '外卖快餐'),
  ('Manner咖啡',          20, '支出', null, 'MannerCoffee',    null, '餐饮食品', '外卖快餐'),
  ('霸王茶姬',            20, '支出', null, '霸王茶姬',        null, '餐饮食品', '外卖快餐'),
  ('蜜雪冰城',            20, '支出', null, '蜜雪冰城',        null, '餐饮食品', '外卖快餐'),
  ('星巴克',              20, '支出', null, '星巴克',          null, '餐饮食品', '外卖快餐'),
  ('甘其食',              20, '支出', null, '甘其食',          null, '餐饮食品', '外卖快餐'),
  ('煎饺小吃',            20, '支出', null, '煎饺',            null, '餐饮食品', '外卖快餐'),
  ('一笼馒头',            20, '支出', null, '一笼馒头',        null, '餐饮食品', '外卖快餐'),
  ('一客一食',            20, '支出', null, '一客一食',        null, '餐饮食品', '外卖快餐'),
  ('小吃货',              20, '支出', null, '小吃货',          null, '餐饮食品', '外卖快餐'),
  ('快客便利店',          25, '支出', null, '快客',            null, '购物消费', '超市便利'),
  ('全家便利店',          25, '支出', null, '全家便利店',      null, '购物消费', '超市便利'),
  ('便利店',              26, '支出', null, '便利店',          null, '购物消费', '超市便利'),
  -- ── 餐饮：生鲜买菜 / 商超 ──────────────────────────────────
  ('盒马鲜生',            30, '支出', null, '盒马',            null, '餐饮食品', '生鲜买菜'),
  ('叮咚买菜',            30, '支出', null, '叮咚买菜',        null, '餐饮食品', '生鲜买菜'),
  ('永辉超市',            30, '支出', null, '永辉',            null, '餐饮食品', '生鲜买菜'),
  ('乐购超市',            30, '支出', null, '乐购',            null, '餐饮食品', '生鲜买菜'),
  ('沃尔玛',              30, '支出', null, '沃尔玛',          null, '餐饮食品', '生鲜买菜'),
  ('山姆会员店',          30, '支出', null, '山姆',            null, '餐饮食品', '生鲜买菜'),
  ('鲜丰水果',            30, '支出', null, '鲜丰水果',        null, '餐饮食品', '生鲜买菜'),
  ('菜市场',              30, '支出', null, '菜市场',          null, '餐饮食品', '生鲜买菜'),
  -- ── 生活服务：快递物流 ────────────────────────────────────
  ('菜鸟裹裹',            40, '支出', null, '菜鸟',            null, '生活服务', '快递物流'),
  ('丰巢快递柜',          40, '支出', null, '丰巢',            null, '生活服务', '快递物流'),
  ('顺丰速运',            40, '支出', null, '顺丰',            null, '生活服务', '快递物流'),
  ('邮政快递',            40, '支出', null, '邮政',            null, '生活服务', '快递物流'),
  -- ── 购物消费：网购平台 ────────────────────────────────────
  ('淘宝购物',            50, '支出', null, '淘宝',            null, '购物消费', '网购平台'),
  ('天猫购物',            50, '支出', null, '天猫',            null, '购物消费', '网购平台'),
  ('拼多多',              50, '支出', null, '拼多多',          null, '购物消费', '网购平台'),
  ('京东',                50, '支出', null, '京东',            null, '购物消费', '网购平台'),
  ('小红书',              50, '支出', null, '小红书',          null, '购物消费', '网购平台'),
  ('1688',                50, '支出', null, '1688',            null, '购物消费', '网购平台'),
  ('闲鱼',                50, '支出', null, '闲鱼',            null, '购物消费', '网购平台'),
  ('唯品会',              50, '支出', null, '唯品会',          null, '购物消费', '网购平台'),
  ('得物',                50, '支出', null, '得物',            null, '购物消费', '网购平台'),
  -- ── 购物消费：服饰美妆 ────────────────────────────────────
  ('优衣库',              60, '支出', null, '优衣库',          null, '购物消费', '服饰美妆'),
  ('服饰鞋包',            60, '支出', null, '服饰',            null, '购物消费', '服饰美妆'),
  ('雅诗兰黛',            60, '支出', null, '雅诗兰黛',        null, '购物消费', '服饰美妆'),
  ('化妆品',              60, '支出', null, '化妆品',          null, '购物消费', '服饰美妆'),
  ('美妆护肤',            60, '支出', null, '美妆',            null, '购物消费', '服饰美妆'),
  ('美容美发',            60, '支出', null, '美容美发',        null, '购物消费', '服饰美妆'),
  -- ── 教育医疗：母婴用品 ────────────────────────────────────
  ('母婴用品',            70, '支出', null, '母婴',            null, '教育医疗', '母婴用品'),
  ('儿童用品',            70, '支出', null, '儿童',            null, '教育医疗', '母婴用品'),
  ('奶粉',                70, '支出', null, '奶粉',            null, '教育医疗', '母婴用品'),
  ('纸尿裤',              70, '支出', null, '纸尿裤',          null, '教育医疗', '母婴用品'),
  -- ── 教育医疗：学费 / 培训费 / 书籍文具 ─────────────────────
  ('幼儿园学费',          74, '支出', null, '幼儿园',          null, '教育医疗', '学费'),
  ('学校学费',            74, '支出', null, '学校',            null, '教育医疗', '学费'),
  ('学费缴纳',            74, '支出', null, null, '学费', '教育医疗', '学费'),
  ('青少年活动中心',      75, '支出', null, '青少年活动中心',  null, '教育医疗', '培训费'),
  ('培训课程',            75, '支出', null, '培训',            null, '教育医疗', '培训费'),
  ('兴趣班',              75, '支出', null, '兴趣班',          null, '教育医疗', '培训费'),
  ('书店',                75, '支出', null, '书店',            null, '教育医疗', '书籍文具'),
  ('文具',                75, '支出', null, '文具',            null, '教育医疗', '书籍文具'),
  -- ── 教育医疗：看病买药 ────────────────────────────────────
  ('医院就诊',            80, '支出', null, '医院',            null, '教育医疗', '看病买药'),
  ('社区卫生',            80, '支出', null, '社区卫生',        null, '教育医疗', '看病买药'),
  ('药房',                80, '支出', null, '药房',            null, '教育医疗', '看病买药'),
  ('药业',                80, '支出', null, '药业',            null, '教育医疗', '看病买药'),
  ('诊所',                80, '支出', null, '诊所',            null, '教育医疗', '看病买药'),
  -- ── 交通出行 ──────────────────────────────────────────────
  ('滴滴出行',            90, '支出', null, '滴滴',            null, '交通出行', '打车公交'),
  ('哈啰出行',            90, '支出', null, '哈啰',            null, '交通出行', '打车公交'),
  ('地铁',                90, '支出', null, '地铁',            null, '交通出行', '打车公交'),
  ('公交',                90, '支出', null, '公交',            null, '交通出行', '打车公交'),
  ('12306',               90, '支出', null, '12306',           null, '交通出行', '火车机票'),
  ('中铁网络',            90, '支出', null, '中铁网络',        null, '交通出行', '火车机票'),
  ('铁路',                90, '支出', null, '铁路',            null, '交通出行', '火车机票'),
  ('充电桩',              95, '支出', null, '充电',            null, '交通出行', '养车充电'),
  ('加油',                95, '支出', null, '加油',            null, '交通出行', '养车充电'),
  ('停车',                95, '支出', null, '停车',            null, '交通出行', '养车充电'),
  -- ── 生活服务：话费流量 ────────────────────────────────────
  ('中国移动话费',        95, '支出', null, '中国移动',        null, '生活服务', '话费流量'),
  ('中国联通话费',        95, '支出', null, '中国联通',        null, '生活服务', '话费流量'),
  ('中国电信话费',        95, '支出', null, '中国电信',        null, '生活服务', '话费流量'),
  -- ── 购物消费：数码电器 ────────────────────────────────────
  ('Apple',               96, '支出', null, 'Apple',           null, '购物消费', '数码电器'),
  ('App Store',           96, '支出', null, 'App Store',       null, '购物消费', '数码电器'),
  ('数码产品',            96, '支出', null, '数码',            null, '购物消费', '数码电器'),
  ('家用电器',            96, '支出', null, '电器',            null, '购物消费', '数码电器'),
  -- ── 休闲人情：酒店旅行 / 影音运动 ─────────────────────────
  ('携程旅行',           100, '支出', null, '携程',            null, '休闲人情', '酒店旅行'),
  ('飞猪旅行',           100, '支出', null, '飞猪',            null, '休闲人情', '酒店旅行'),
  ('酒店住宿',           100, '支出', null, '酒店',            null, '休闲人情', '酒店旅行'),
  ('旅游度假',           100, '支出', null, '旅游',            null, '休闲人情', '酒店旅行'),
  ('度假酒店',           100, '支出', null, '度假',            null, '休闲人情', '酒店旅行'),
  ('电影演出',           100, '支出', null, '电影',            null, '休闲人情', '影音运动'),
  ('影院',               100, '支出', null, '影院',            null, '休闲人情', '影音运动'),
  ('健身',               100, '支出', null, '健身',            null, '休闲人情', '影音运动'),
  ('运动户外',           100, '支出', null, '户外',            null, '休闲人情', '影音运动'),
  -- ── 休闲人情：红包转账（收支都归类） ──────────────────────
  ('微信红包',           110, null,   null, '微信红包',        null, '休闲人情', '红包转账'),
  ('红包',               110, null,   null, '红包',            null, '休闲人情', '红包转账'),
  ('群收款',             110, null,   null, '群收款',          null, '休闲人情', '红包转账'),
  ('亲属卡',             110, null,   null, '亲属卡',          null, '休闲人情', '红包转账'),
  ('转账往来',           115, null,   null, '转账',            null, '休闲人情', '红包转账'),
  -- ── 休闲人情：宠物用品 ────────────────────────────────────
  ('宠物用品',           130, '支出', null, '宠物',            null, '休闲人情', '宠物用品'),
  -- ── 金融保险 ──────────────────────────────────────────────
  ('余额宝',             120, null,   null, '余额宝',          null, '金融保险', '投资理财'),
  ('余利宝',             120, null,   null, '余利宝',          null, '金融保险', '投资理财'),
  ('基金理财',           120, null,   null, '基金',            null, '金融保险', '投资理财'),
  ('蚂蚁财富',           120, null,   null, '蚂蚁财富',        null, '金融保险', '投资理财'),
  ('网商银行',           120, null,   null, '网商银行',        null, '金融保险', '投资理财'),
  ('招商银行',           120, null,   null, '招商银行',        null, '金融保险', '投资理财'),
  ('保险',               125, null,   null, '保险',            null, '金融保险', '保险保障'),
  ('相互宝',             125, null,   null, '相互宝',          null, '金融保险', '保险保障'),
  -- ── 交易类型兜底（覆盖面大，优先级最低） ──────────────────
  ('类型-餐饮美食',      800, '支出', '餐饮美食',  null, null, '餐饮食品', null),
  ('类型-日用百货',      800, '支出', '日用百货',  null, null, '购物消费', null),
  ('类型-服饰装扮',      800, '支出', '服饰装扮',  null, null, '购物消费', '服饰美妆'),
  ('类型-医疗健康',      800, '支出', '医疗健康',  null, null, '教育医疗', '看病买药'),
  ('类型-母婴亲子',      800, '支出', '母婴亲子',  null, null, '教育医疗', '母婴用品'),
  ('类型-交通出行',      800, '支出', '交通出行',  null, null, '交通出行', null),
  ('类型-家居家装',      800, '支出', '家居家装',  null, null, '购物消费', '家居用品'),
  ('类型-数码电器',      800, '支出', '数码电器',  null, null, '购物消费', '数码电器'),
  ('类型-文化休闲',      800, '支出', '文化休闲',  null, null, '休闲人情', null),
  ('类型-酒店旅游',      800, '支出', '酒店旅游',  null, null, '休闲人情', '酒店旅行'),
  ('类型-美容美发',      800, '支出', '美容美发',  null, null, '购物消费', '服饰美妆'),
  ('类型-宠物',          800, '支出', '宠物',      null, null, '休闲人情', '宠物用品'),
  ('类型-教育培训',      800, '支出', '教育培训',  null, null, '教育医疗', '培训费'),
  ('类型-充值缴费',      800, '支出', '充值缴费',  null, null, '生活服务', '水电燃气'),
  ('类型-爱车养车',      800, '支出', '爱车养车',  null, null, '交通出行', '养车充电'),
  ('类型-运动户外',      800, '支出', '运动户外',  null, null, '休闲人情', '影音运动'),
  ('类型-投资理财',      810, null,   '投资理财',  null, null, '金融保险', '投资理财'),
  ('类型-保险',          810, null,   '保险',      null, null, '金融保险', '保险保障'),
  ('类型-商业服务',      900, '支出', '商业服务',  null, null, '其他',     null),
  ('类型-生活服务',      900, '支出', '生活服务',  null, null, '其他',     null),
  ('类型-二维码付款',    900, '支出', '扫二维码付款', null, null, '其他',  null),
  ('类型-商户消费',      900, '支出', '商户消费',  null, null, '其他',     null),
  ('类型-其他',          950, '支出', '其他',      null, null, '其他',     null),
  ('类型-微信红包',      910, null,   '微信红包',  null, null, '休闲人情', null),
  ('类型-群红包',        910, null,   '微信红包（群红包）', null, null, '休闲人情', null),
  ('类型-单发红包',      910, null,   '微信红包（单发）',   null, null, '休闲人情', null),
  ('类型-转账红包',      910, null,   '转账红包',  null, null, '休闲人情', null),
  ('类型-转账',          920, null,   '转账',      null, null, '休闲人情', null),
  ('类型-群收款',        920, null,   '群收款',    null, null, '休闲人情', null),
  ('类型-亲属卡',        920, null,   '亲属卡交易', null, null, '休闲人情', null)
)
insert into public.bill_category_rules
  (id, family_id, rule_name, priority, enabled, source, direction,
   trade_type_pattern, counterparty_pattern, commodity_pattern, match_type, category_id)
select
  md5('billrule:' || f.id::text || ':' || r.rule_name)::uuid,
  f.id,
  r.rule_name,
  r.priority,
  true,
  null,
  r.direction,
  r.trade_type_pattern,
  r.counterparty_pattern,
  r.commodity_pattern,
  'all',
  case when r.child is null
       then pg_temp.cat_id(f.id, null, r.parent)
       else pg_temp.cat_id(f.id, r.parent, r.child)
  end
from fam f, r
on conflict (id) do update
  set priority = excluded.priority,
      direction = excluded.direction,
      trade_type_pattern = excluded.trade_type_pattern,
      counterparty_pattern = excluded.counterparty_pattern,
      commodity_pattern = excluded.commodity_pattern,
      category_id = excluded.category_id,
      enabled = true;

-- 5) 立即重新归类全部账单
--    内置最新版 apply_category_rules（与 scripts/create-bill-apply-rules-rpc.sql 一致）。
--    旧版按「账单 × 规则」逐对调用函数，1.5 万条账单 × 130 条规则会触发语句超时；
--    这里先替换为集合式实现（关键词先拆表，再做一次连接），避免执行超时。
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
      and lower(coalesce(d.category_source, '')) not in ('manual', 'user', '人工', '手动')
  ),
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

-- 刷新 PostgREST 架构缓存，否则前端调用会报 PGRST202「找不到 rpc」
notify pgrst, 'reload schema';

select public.apply_category_rules(
  (select id from public.families order by created_at asc limit 1)
) as classified_rows;

-- 6) 结果核对：一级分类 / 笔数 / 支出金额
select
  coalesce(p.name, c.name) as 一级分类,
  count(*) as 笔数,
  round(sum(case when d.transaction_nature = 'expense' then d.net_amount else 0 end), 2) as 支出合计
from public.bill_dwd d
join public.bill_categories c on c.id = d.category_id
left join public.bill_categories p on p.id = c.parent_id
group by 1
order by 3 desc;

-- 未归类统计（可继续补规则）
select count(*) as 未归类笔数
from public.bill_dwd
where category_id is null;

drop function if exists pg_temp.cat_id(uuid, text, text);
