/**
 * 订单取消服务费计算（v1.7.16，唯一真源）
 *
 * 规则（边界口径：正好 48h / 24h 均算收费侧）：
 *   - 距取车 > 48h ：免费取消，退全额
 *   - 24h < x <= 48h：服务费 = 实付 50%，退剩余部分
 *   - x <= 24h（含已过取车时间）：服务费 = 实付 100%，零退款
 *
 * 金额口径：以「分」计算保证不丢钱——服务费按分四舍五入，退款 = 实付 - 服务费。
 * 时间口径：取车时间以服务端 now 对比（pickup_time 为毫秒时间戳字符串），不信任客户端。
 *
 * 券退回（v1.7.16 用户决策）：取消/退款一律不退优惠券，券保持已使用状态。
 */
const RULE = {
  FREE_HOURS: 48, // 超过该小时数免费取消
  HALF_HOURS: 24, // 超过该小时数（且 <= FREE_HOURS）收 50%
  HALF_RATE: 0.5,
};

/**
 * 计算取消费
 * @param {string} pickupTime pp_order.pickup_time（毫秒时间戳字符串）
 * @param {number|string} payAmount 实付金额（元）
 * @param {number} [now] 当前毫秒时间戳（测试注入用，缺省 Date.now()）
 * @returns {{level:'free'|'half'|'full', cancel_fee:number, refund_fee:number, cancel_hours:number, rule_text:string}}
 * @throws 取车时间无法解析时抛错（绝不放免费取消）
 */
function calcCancelFee(pickupTime, payAmount, now = Date.now()) {
  const pickupMs = parseInt(pickupTime, 10);
  if (!Number.isFinite(pickupMs) || pickupMs <= 0) {
    throw new Error('取车时间数据异常，无法计算取消费，请联系客服');
  }
  const hoursLeft = (pickupMs - now) / 3600e3;
  const paidCents = Math.round(Number(payAmount) * 100);
  if (!Number.isFinite(paidCents) || paidCents <= 0) {
    throw new Error('订单实付金额异常，无法计算取消费，请联系客服');
  }

  let level, feeCents;
  if (hoursLeft > RULE.FREE_HOURS) {
    level = 'free';
    feeCents = 0;
  } else if (hoursLeft > RULE.HALF_HOURS) {
    level = 'half';
    feeCents = Math.round(paidCents * RULE.HALF_RATE);
  } else {
    level = 'full'; // 含已过取车时间（hoursLeft < 0）
    feeCents = paidCents;
  }
  const refundCents = paidCents - feeCents;
  const hours = Math.max(0, Math.round(hoursLeft * 10) / 10);
  const fee = feeCents / 100;
  const refund = refundCents / 100;

  const rule_text =
    level === 'free'
      ? `距取车约 ${hours} 小时（48小时外），可免费取消，全额退款 ¥${refund.toFixed(2)}`
      : level === 'half'
      ? `距取车约 ${hours} 小时（48小时内），取消将收取平台服务费 ¥${fee.toFixed(2)}（订单金额50%），实际退款 ¥${refund.toFixed(2)}`
      : `距取车不足 24 小时，取消将收取全额服务费 ¥${fee.toFixed(2)}，不退款`;

  return { level, cancel_fee: fee, refund_fee: refund, cancel_hours: hours, rule_text };
}

module.exports = { calcCancelFee, RULE };
