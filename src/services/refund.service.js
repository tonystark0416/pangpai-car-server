/**
 * 订单退款业务服务（v1.6.11）
 *
 * 统一管理「调用微信支付退款 + 更新订单状态」的流程，供管理后台与小程序 C 端共用，
 * 两端差异（是否校验订单状态）放在各自的控制器里，保证状态变更口径一致：
 *   退款成功 → pay_status=2（已退款）、order_status=4（已取消）
 */
const WechatPayV2 = require('./wechat/pay');
const config = require('../config');
const orderModel = require('../models/order.model');
const payModel = require('../models/pay.model');

const wechatPay = new WechatPayV2(config.wxPay);

/** 退款单号：R + 订单号；第 N 笔（N>1）为 R+订单号+N——v1.7.16 补退服务费同一订单可多次退款，固定单号会撞号被微信拒绝 */
function genRefundNo(orderSn, seq = 1) {
  return seq > 1 ? 'R' + orderSn + seq : 'R' + orderSn;
}

/**
 * 查订单累计成功退款（元）——pp_pay_record 中 record_type=退款 且 status=SUCCESS 的金额之和
 * 含微信商户平台手工退款（后台「同步」补记的流水），口径与每日对账一致
 */
async function getRefundedTotal(orderSn) {
  const rows = await payModel.listByOrderSn(orderSn);
  return rows
    .filter((r) => Number(r.record_type) === 2 && r.status === 'SUCCESS')
    .reduce((sum, r) => sum + Number(r.amount || 0), 0);
}

/**
 * 执行退款
 * v1.7.3：退款金额口径由 total_price 改为 **pay_amount（实付）**
 *   - 微信退款接口的 total_fee 必须是**原支付金额**，用券后若不改会导致退款失败
 *   - v1.7.16：退款后优惠券不再退回（所有订单退款一律不退券）
 * @param {object} order 订单对象（至少含 order_sn、pay_amount/total_price、uid）
 * @param {object} [options]
 * @param {number} [options.refundFee] 退款金额（元），缺省为全额实付
 * @param {number} [options.cancelFee] 平台服务费（元）——取消服务费链路传入，落 cancel_fee/cancel_time
 * @param {boolean} [options.deductCancelFee] v1.7.18 补退服务费后按本次退款金额冲减 cancel_fee（下限 0），仅管理端补退传
 * @param {string} [options.refundDesc] 退款原因
 * @returns {object} { refundFee, wxResult, couponReturned }
 */
async function refundOrder(order, options = {}) {
  if (!order || !order.order_sn) {
    throw new Error('订单不存在');
  }
  // v1.7.16：补退服务费场景放行 pay_status=2（已退款）订单——必须显式传 allowPartialRefunded 且带金额；
  // 小程序端 cancelRefund 不传此开关，用户无法自助触发二次退款
  const partialRefunded = Number(order.pay_status) === 2;
  if (partialRefunded && !options.allowPartialRefunded) {
    throw new Error(`订单已退款（pay_status=2），补退需走管理后台「补退服务费」`);
  }
  if (!partialRefunded && order.pay_status !== undefined && Number(order.pay_status) !== 1) {
    // 未支付订单调用会在微信侧报「订单不可退款」，此处提前给出可读错误
    throw new Error(`订单当前支付状态不允许退款（pay_status=${order.pay_status}，需为 1 已支付）`);
  }

  // v1.7.3：以实付金额为准（历史订单 pay_amount 已回填为 total_price）
  const paidAmount = Number(order.pay_amount ?? order.total_price);
  const totalFee = Math.round(paidAmount * 100); // 元 → 分（微信侧要求为原支付金额）
  const refundFee = options.refundFee
    ? Math.round(Number(options.refundFee) * 100)
    : totalFee;

  if (!refundFee || refundFee <= 0 || refundFee > totalFee) {
    throw new Error(`退款金额不合法：￥${options.refundFee || paidAmount}（订单实付 ￥${paidAmount}）`);
  }

  // v1.7.16：累计退款封顶校验（本次 + 已退累计 ≤ 实付）；微信侧自身也有此校验，双保险
  const refundedTotal = await getRefundedTotal(order.order_sn);
  const refundedCents = Math.round(refundedTotal * 100);
  if (refundedCents + refundFee > totalFee) {
    throw new Error(
      `累计退款将超过实付金额：已退 ￥${refundedTotal.toFixed(2)} + 本次 ￥${refundFee / 100} > 实付 ￥${paidAmount}`
    );
  }
  // 退款单号序号：本地已有退款流水数 + 1（第 1 笔保持 R+订单号 历史规则）
  const refundSeq = (await payModel.listByOrderSn(order.order_sn)).filter((r) => Number(r.record_type) === 2).length + 1;

  const wxResult = await wechatPay.refund({
    outTradeNo: order.order_sn,
    outRefundNo: genRefundNo(order.order_sn, refundSeq),
    totalFee,
    refundFee,
    refundDesc: options.refundDesc || '订单退款',
  });

  // 微信退款成功后再落库（失败抛错由上层处理，不污染订单状态）
  // v1.7.16：cancelFee 由取消服务费链路传入（元），同时落 cancel_fee/cancel_time；admin 全额退款不传
  const affected = await orderModel.markOrderRefunded(order.order_sn, options.cancelFee);
  if (affected === -1) {
    throw new Error('退款已在微信侧成功，但订单状态更新失败，请人工核对订单号 ' + order.order_sn);
  }

  // v1.7.18：补退服务费后按本次退款金额冲减 cancel_fee（管理端补退专用开关）
  // 必须在 markOrderRefunded 之后——否则 C 端首退传的 cancelFee 会被冲减逻辑覆盖语义
  if (options.deductCancelFee) {
    const dec = await orderModel.decrementCancelFee(order.order_sn, refundFee / 100);
    if (dec === -1) {
      console.error('[refund] 补退服务费冲减 cancel_fee 失败:', order.order_sn);
    }
  }

  // v1.7.9：写退款流水——此前退款只改订单状态，退了多少/何时退的/到账没到，本地一概查不到
  // 流水写入失败不阻断退款主流程（钱已经在微信侧退了），后台可点「同步」补记
  try {
    await payModel.savePayRecord(
      payModel.buildPayRecordFromRefund(order, wxResult, {
        outRefundNo: genRefundNo(order.order_sn, refundSeq),
        refundFee: refundFee / 100,
        source: 'refund',
      })
    );
  } catch (e) {
    console.error('[refund] 退款流水写入失败:', order.order_sn, e.message);
  }

  // v1.7.16：取消/退款一律不退优惠券（用户决策），券保持已使用状态。
  // 此前的 v1.7.3 退券逻辑已移除；pp_user_coupon 中该订单用掉的券不再恢复。

  // 返回累计已退（含本次）供后台弹窗展示「三笔账」
  return { refundFee: refundFee / 100, refundedTotal: (refundedCents + refundFee) / 100, refundSeq, wxResult };
}

module.exports = { refundOrder, genRefundNo, getRefundedTotal };
