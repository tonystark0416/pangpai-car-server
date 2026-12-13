/**
 * v1.7.18 一次性修复脚本：补录同订单多笔退款流水 + 修正 cancel_fee
 *
 * 背景（订单 PP20261214000042 暴露）：
 *   v1.7.9 的流水表唯一键 uk_pay(record_type,out_trade_no) 导致同一订单的第二笔退款
 *   命中 uk_pay 被 ON DUPLICATE KEY UPDATE 覆盖，本地只剩第一笔流水；
 *   连带 getRefundedTotal 少算、refundSeq 总是 2（下次补退与微信侧撞号）。
 *   v1.7.18 已改代码：退款流水不再写 out_trade_no，幂等交给 uk_refund_no。
 *
 * 本脚本做两件事（均幂等）：
 *   1. 调微信 refundQuery(out_trade_no) 拿该订单全部退款笔数，逐笔对比本地 pp_pay_record
 *      的 out_refund_no，补录缺失的退款流水（source='backfill'，raw 存微信原文）；
 *   2. 用微信退款总额折算「应保留的 cancel_fee」= MAX(0, 原服务费 - 补退金额)，
 *      把被补退的服务费冲减掉（默认按 cancel_fee 全额已退处理，见下方 CANCEL_FEE_MODE）。
 *
 * 运行：
 *   node scripts/fix_refund_records.js PP20261214000042          # dry-run，只打印不写库
 *   node scripts/fix_refund_records.js PP20261214000042 --apply   # 实际写入（幂等，可重复跑）
 */
const path = require('path');
const config = require('../src/config');
const MySQL = require('../src/utils/mysql');
const WechatPayV2 = require('../src/services/wechat/pay');
const payModel = require('../src/models/pay.model');
const orderModel = require('../src/models/order.model');

const APPLY = process.argv.includes('--apply');
const orderSn = process.argv.find((a) => /^PP\d+/.test(a));

// cancel_fee 修正策略：
//   'auto'   —— 补退金额 = 订单实付 - 微信尚未退的部分；即 cancel_fee 冲减到
//               MAX(0, pay_amount - 微信退款总额)。适用于「服务费是唯一未退部分」的取消单。
//   'zero'   —— 直接把 cancel_fee 置 0（用户明确表示服务费已全额补退时用）。
// 默认 auto；本单微信已退 249=实付，auto 结果即 0，与 zero 一致。
const CANCEL_FEE_MODE = 'auto';

function idx(wx, name, i) {
  return wx[`${name}_${i}`] !== undefined ? wx[`${name}_${i}`] : wx[name];
}

/** 把微信第 i 笔退款归一成 buildPayRecordFromRefund 认识的 _0 结构 */
function normalizeRefund(wx, i) {
  const out = { ...wx, result_code: wx.result_code || 'SUCCESS' };
  ['out_refund_no', 'refund_status', 'refund_fee', 'refund_id', 'refund_success_time',
    'refund_recv_accout', 'cash_refund_fee', 'refund_account', 'refund_channel'].forEach((k) => {
    out[`${k}_0`] = idx(wx, k, i);
  });
  return out;
}

async function main() {
  if (!orderSn) {
    console.error('用法：node scripts/fix_refund_records.js <订单号> [--apply]');
    process.exit(1);
  }
  const db = new MySQL();
  const wx = new WechatPayV2(config.wxPay);
  try {
    const orders = await db.query('SELECT order_sn, uid, pay_amount, total_price, cancel_fee, pay_status, order_status FROM pp_order WHERE order_sn = ?', [orderSn]);
    if (!orders.length) throw new Error('订单不存在：' + orderSn);
    const order = orders[0];

    const qr = await wx.refundQuery({ outTradeNo: orderSn });
    if (qr.result_code !== 'SUCCESS') {
      throw new Error(`微信退款查询失败：${qr.err_code || ''} ${qr.err_code_des || qr.return_msg || ''}`);
    }
    const count = Number(qr.refund_count || 0);

    const localRows = await payModel.listByOrderSn(orderSn);
    const localRefunds = localRows.filter((r) => Number(r.record_type) === 2);
    const localByRefundNo = new Map(localRefunds.map((r) => [r.out_refund_no, r]));

    console.log(`\n订单 ${orderSn}｜实付 ￥${order.pay_amount ?? order.total_price}｜cancel_fee ￥${order.cancel_fee ?? 'NULL'}`);
    console.log(`微信退款 ${count} 笔，本地退款流水 ${localRefunds.length} 条\n`);

    let wxRefundTotal = 0;
    const toBackfill = [];
    for (let i = 0; i < count; i++) {
      const refNo = idx(qr, 'out_refund_no', i);
      const fee = Number(idx(qr, 'refund_fee', i) || 0) / 100;
      const status = idx(qr, 'refund_status', i);
      wxRefundTotal += fee;
      const exists = localByRefundNo.get(refNo);
      console.log(`  #${i + 1} ${refNo} ￥${fee.toFixed(2)} ${status} —— 本地${exists ? `已有(id=${exists.id}, ￥${Number(exists.amount).toFixed(2)})` : '缺失，待补录'}`);
      if (!exists && status === 'SUCCESS') {
        toBackfill.push(payModel.buildPayRecordFromRefund(order, normalizeRefund(qr, i), {
          outRefundNo: refNo,
          refundFee: fee,
          source: 'backfill',
        }));
      }
    }
    wxRefundTotal = Number(wxRefundTotal.toFixed(2));
    console.log(`  微信退款合计 ￥${wxRefundTotal.toFixed(2)}\n`);

    // cancel_fee 目标值
    const paid = Number(order.pay_amount ?? order.total_price);
    const targetFee = CANCEL_FEE_MODE === 'zero'
      ? 0
      : Number(Math.max(0, paid - wxRefundTotal).toFixed(2));
    const currentFee = Number(order.cancel_fee ?? 0);
    console.log(`cancel_fee 修正（${CANCEL_FEE_MODE}）：￥${currentFee.toFixed(2)} → ￥${targetFee.toFixed(2)}`);

    if (!APPLY) {
      console.log('\n[dry-run] 未写库。确认无误后加 --apply 执行。\n');
      return;
    }

    // 1) 补录缺失流水
    for (const rec of toBackfill) {
      const r = await payModel.savePayRecord(rec);
      console.log(`  ✓ 补录流水 ${rec.out_refund_no} ￥${Number(rec.amount).toFixed(2)}（${r === 1 ? '新增' : '更新'}）`);
    }

    // 2) 修正 cancel_fee：按当前值与目标值的差额冲减/回补（用 UPDATE 保证幂等，重跑不动）
    if (Math.abs(currentFee - targetFee) > 0.001) {
      const delta = Number((currentFee - targetFee).toFixed(2));
      if (delta > 0) {
        await orderModel.decrementCancelFee(orderSn, delta);
        console.log(`  ✓ cancel_fee 冲减 ￥${delta.toFixed(2)} → ￥${targetFee.toFixed(2)}`);
      } else {
        await db.query('UPDATE pp_order SET cancel_fee = ? WHERE order_sn = ?', [targetFee, orderSn]);
        console.log(`  ✓ cancel_fee 回补至 ￥${targetFee.toFixed(2)}`);
      }
    } else {
      console.log('  · cancel_fee 已正确，跳过');
    }

    console.log('\n修复完成（幂等，可重复运行核对）。\n');
  } finally {
    db.close();
  }
}

main().catch((e) => { console.error('修复失败:', e.message); process.exit(1); });
