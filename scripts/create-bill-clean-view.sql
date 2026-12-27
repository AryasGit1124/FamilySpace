-- 账单清洗视图：决定 bill_ods 中每一行是 KEEP 还是 REMOVE，
-- 计算退款抵扣后的净额，并归一收支性质。
--
-- 消费方：process_bill_batch（scripts/alter-bill-dwd-raw-data.sql）
--   KEEP   → 写入 bill_dwd
--   REMOVE → 写入 bill_dwd_drop（带 drop_reason = clean_reason）
--   net_amount / transaction_nature / original_amount → 一并写入 bill_dwd
--
-- 说明：结构与线上库当前定义保持一致（含各分支判定顺序），仅做可读性整理：
--   ~~* 改写为 ilike，= ANY(ARRAY[...]) 改写为 in (...)，语义完全相同。
-- 幂等：可重复执行。

create or replace view public.v_bill_clean_preview as
with base as (
  select
    o.id,
    o.family_id,
    o.source,
    o.batch_id,
    o.row_index,
    o.trade_time,
    o.trade_type,
    o.counterparty,
    o.account,
    o.commodity,
    o.direction,
    o.amount,
    o.pay_method,
    o.status,
    o.trade_no,
    o.merchant_no,
    o.remark,
    o.raw_data,
    o.created_at,
    o.category_id,
    o.creator_id,
    o.creator_name,
    coalesce(o.amount, 0)::numeric(14, 2) as original_amount,
    -- 关键词匹配用的整行文本（规则匹配、自转账识别都基于它）
    concat_ws(
      ' ',
      coalesce(o.trade_type, ''),
      coalesce(o.counterparty, ''),
      coalesce(o.account, ''),
      coalesce(o.commodity, ''),
      coalesce(o.pay_method, ''),
      coalesce(o.status, ''),
      coalesce(o.remark, '')
    ) as match_text
  from public.bill_ods o
),
-- 支付宝退款行：按「家庭 + 商户订单号」汇总退款金额，用于抵扣对应的支出行。
-- 注意：聚合范围是整个 bill_ods，不限于当前批次，所以分批导入也能正确抵扣。
alipay_refund as (
  select
    b.family_id,
    b.merchant_no,
    sum(b.original_amount) as refund_amount
  from base b
  where b.source = 'alipay'
    and b.merchant_no is not null
    and b.merchant_no <> ''
    and (
      b.trade_type = '退款'
      or coalesce(b.status, '') ilike '%退款成功%'
      or coalesce(b.commodity, '') ilike '退款-%'
    )
  group by b.family_id, b.merchant_no
),
normalized as (
  select
    b.id,
    b.family_id,
    b.source,
    b.batch_id,
    b.row_index,
    b.trade_time,
    b.trade_type,
    b.counterparty,
    b.account,
    b.commodity,
    b.direction,
    b.amount,
    b.pay_method,
    b.status,
    b.trade_no,
    b.merchant_no,
    b.remark,
    b.raw_data,
    b.created_at,
    b.category_id,
    b.creator_id,
    b.creator_name,
    b.original_amount,
    b.match_text,
    -- 退款额：支付宝按商户订单号聚合；微信按状态文案（全额 / 已退款(金额)）
    case
      when b.source = 'alipay' and b.direction = '支出' and b.merchant_no is not null
        then least(b.original_amount, coalesce(ar.refund_amount, 0))
      when b.source = 'wechat' and b.direction = '支出'
        and coalesce(b.status, '') ilike '%已全额退款%'
        then b.original_amount
      when b.source = 'wechat' and b.direction = '支出'
        and coalesce(b.status, '') ilike '%已退款(%'
        then least(
          b.original_amount,
          coalesce(nullif(substring(b.status from '([0-9]+(?:\.[0-9]+)?)'), '')::numeric, 0)
        )
      else 0::numeric
    end::numeric(14, 2) as refund_amount
  from base b
  left join alipay_refund ar
    on ar.family_id = b.family_id
   and ar.merchant_no = b.merchant_no
),
classified as (
  select
    n.id,
    n.family_id,
    n.source,
    n.batch_id,
    n.row_index,
    n.trade_time,
    n.trade_type,
    n.counterparty,
    n.account,
    n.commodity,
    n.direction,
    n.amount,
    n.pay_method,
    n.status,
    n.trade_no,
    n.merchant_no,
    n.remark,
    n.raw_data,
    n.created_at,
    n.category_id,
    n.creator_id,
    n.creator_name,
    n.original_amount,
    n.match_text,
    n.refund_amount,
    -- 净额 = 原额 − 退款，不允许为负
    greatest(n.original_amount - n.refund_amount, 0)::numeric(14, 2) as net_amount,
    -- 判定顺序即优先级，先命中先返回
    case
      when n.original_amount = 0 then 'REMOVE'
      when n.source = 'alipay' and (
        n.trade_type = '退款'
        or coalesce(n.status, '') ilike '%退款成功%'
        or coalesce(n.commodity, '') ilike '退款-%'
      ) then 'REMOVE'
      when n.source = 'alipay' and coalesce(n.status, '') in ('失败', '已关闭') then 'REMOVE'
      when n.source = 'alipay' and coalesce(n.status, '') = '交易关闭' then 'REMOVE'
      -- 信贷还款（花呗 / 借呗 / 网商贷 / 白条 / 月付）：
      -- 消费行已经算过一次支出，还款行再算一次就是把同一笔钱记两遍，所以剔除。
      -- 不依赖 direction，因为花呗还款在支付宝账单里常被标成「支出」而非「不计收支」。
      when n.source = 'alipay' and (
        (n.match_text ilike '%花呗%' and n.match_text ilike '%还款%')
        or (n.match_text ilike '%借呗%' and n.match_text ilike '%还款%')
        or (n.match_text ilike '%网商贷%' and n.match_text ilike '%还款%')
        or (n.match_text ilike '%白条%' and n.match_text ilike '%还款%')
        or (n.match_text ilike '%月付%' and n.match_text ilike '%还款%')
      ) then 'REMOVE'
      -- 资金搬运兜底：「不计收支」默认不参与家庭收支统计，一律剔除。
      -- 不列类目、不列关键词，新出来的还款/理财名目不用再补规则。
      -- 唯一例外是亲情卡——别人代付的真实消费，钱没从自己账户走，但东西是自己消费的。
      when n.source = 'alipay'
        and n.direction = '不计收支'
        and coalesce(n.pay_method, '') not ilike '%亲情卡%'
        then 'REMOVE'
      -- 账户之间自己转钱（网商银行 / 余额宝 / 余利宝）：
      -- 「转出到网商银行」这类行会被支付宝标成「支出」而不是「不计收支」，
      -- 上一条兜底拦不住，所以单独按对手方 / 商品说明判断。
      -- 只看 counterparty / commodity，不看 match_text：pay_method 里出现
      -- 「网商银行储蓄卡」是真实消费的付款方式，用 match_text 会误删正常支出。
      when n.source = 'alipay'
        and coalesce(n.pay_method, '') not ilike '%亲情卡%'
        and (
          n.counterparty ilike '%网商银行%' or n.commodity ilike '%网商银行%'
          or n.counterparty ilike '%余额宝%' or n.commodity ilike '%余额宝%'
          or n.counterparty ilike '%余利宝%' or n.commodity ilike '%余利宝%'
        ) then 'REMOVE'
      when n.source = 'wechat' and n.trade_type = '转账' and n.direction = '支出'
        and (
          coalesce(n.status, '') ilike '%对方已退还%'
          or coalesce(n.status, '') ilike '%已全额退款%'
        ) then 'REMOVE'
      when n.source = 'wechat' and n.trade_type = '转账-退款' and n.direction = '收入' then 'REMOVE'
      when n.source = 'wechat' and coalesce(n.trade_type, '') ilike '%红包%'
        and coalesce(n.trade_type, '') not ilike '%退款%'
        and n.direction = '支出'
        and coalesce(n.status, '') ilike '%已全额退款%' then 'REMOVE'
      when n.source = 'wechat' and coalesce(n.trade_type, '') ilike '%红包%退款%'
        and n.direction = '收入' then 'REMOVE'
      when n.source = 'wechat' and n.direction = '收入'
        and (
          coalesce(n.trade_type, '') ilike '%退款%'
          or coalesce(n.status, '') ilike '%退款%'
        ) then 'REMOVE'
      when n.refund_amount >= n.original_amount and n.refund_amount > 0 then 'REMOVE'
      else 'KEEP'
    end as clean_status,
    -- 与 clean_status 一一对应的原因码，写入 bill_dwd_drop.drop_reason
    case
      when n.original_amount = 0 then 'ZERO_AMOUNT'
      when n.source = 'alipay' and (
        n.trade_type = '退款'
        or coalesce(n.status, '') ilike '%退款成功%'
        or coalesce(n.commodity, '') ilike '退款-%'
      ) then 'ALIPAY_REFUND_ROW'
      when n.source = 'alipay' and coalesce(n.status, '') in ('失败', '已关闭', '交易关闭')
        then 'ALIPAY_INVALID_OR_CLOSED'
      when n.source = 'alipay' and (
        (n.match_text ilike '%花呗%' and n.match_text ilike '%还款%')
        or (n.match_text ilike '%借呗%' and n.match_text ilike '%还款%')
        or (n.match_text ilike '%网商贷%' and n.match_text ilike '%还款%')
        or (n.match_text ilike '%白条%' and n.match_text ilike '%还款%')
        or (n.match_text ilike '%月付%' and n.match_text ilike '%还款%')
      ) then 'CREDIT_REPAYMENT'
      when n.source = 'alipay'
        and n.direction = '不计收支'
        and coalesce(n.pay_method, '') not ilike '%亲情卡%'
        then 'CASH_TRANSFER'
      when n.source = 'alipay'
        and coalesce(n.pay_method, '') not ilike '%亲情卡%'
        and (
          n.counterparty ilike '%网商银行%' or n.commodity ilike '%网商银行%'
          or n.counterparty ilike '%余额宝%' or n.commodity ilike '%余额宝%'
          or n.counterparty ilike '%余利宝%' or n.commodity ilike '%余利宝%'
        ) then 'CASH_TRANSFER'
      when n.source = 'wechat' and n.trade_type = '转账' and n.direction = '支出'
        and (
          coalesce(n.status, '') ilike '%对方已退还%'
          or coalesce(n.status, '') ilike '%已全额退款%'
        ) then 'WECHAT_TRANSFER_RETURNED'
      when n.source = 'wechat' and n.trade_type = '转账-退款' then 'WECHAT_TRANSFER_REFUND_ROW'
      when n.source = 'wechat' and coalesce(n.trade_type, '') ilike '%红包%'
        and n.direction = '支出'
        and coalesce(n.status, '') ilike '%已全额退款%' then 'WECHAT_RED_PACKET_RETURNED'
      when n.source = 'wechat' and coalesce(n.trade_type, '') ilike '%红包%退款%'
        then 'WECHAT_RED_PACKET_REFUND_ROW'
      when n.source = 'wechat' and n.direction = '收入'
        and (
          coalesce(n.trade_type, '') ilike '%退款%'
          or coalesce(n.status, '') ilike '%退款%'
        ) then 'WECHAT_REFUND_INCOME_ROW'
      when n.refund_amount >= n.original_amount and n.refund_amount > 0 then 'FULL_REFUND'
      when n.refund_amount > 0 and n.refund_amount < n.original_amount then 'PARTIAL_REFUND'
      else 'NORMAL'
    end as clean_reason,
    -- 收支性质：亲情卡/亲属卡一律算支出；转账、提现、充值算 transfer；投资理财单独一类
    case
      when coalesce(n.pay_method, '') ilike '%亲情卡%'
        or coalesce(n.trade_type, '') ilike '%亲属卡%' then 'expense'
      when n.direction = '支出' and n.trade_type not in ('转账', '转账-退款') then 'expense'
      when n.direction = '收入' and coalesce(n.trade_type, '') not ilike '%退款%' then 'income'
      when n.trade_type = '转账'
        or n.match_text ilike '%提现%'
        or n.match_text ilike '%充值%' then 'transfer'
      when n.trade_type = '投资理财' then 'investment'
      else 'other'
    end as transaction_nature
  from normalized n
)
select
  id as ods_id,
  family_id,
  source,
  batch_id,
  trade_time,
  trade_type,
  counterparty,
  account,
  commodity,
  direction,
  pay_method,
  trade_no,
  merchant_no,
  remark,
  original_amount,
  refund_amount,
  net_amount,
  clean_status,
  clean_reason,
  transaction_nature,
  creator_id,
  creator_name
from classified;

comment on view public.v_bill_clean_preview is
  '账单清洗视图：bill_ods → KEEP/REMOVE 判定、退款抵扣净额、收支性质归一。由 process_bill_batch 消费。';

-- 前端统计与清洗函数均以登录用户身份读取该视图
grant select on public.v_bill_clean_preview to authenticated;
