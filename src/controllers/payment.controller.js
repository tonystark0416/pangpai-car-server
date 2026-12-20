/**
 * 支付控制器（微信支付 V2）
 */
const WechatPayV2 = require('../services/wechat/pay');
const config = require('../config');
const work = require('../services/wechat/work');
const orderModel = require('../models/order.model');
const refundService = require('../services/refund.service');
const { calcCancelFee } = require('../services/cancel-fee.service');
const payModel = require('../models/pay.model');
const ads = require('../services/tencentAds.service');

const wechatPay = new WechatPayV2(config.wxPay);

class PaymentController {
  /**
   * JSAPI（小程序）支付下单
   * @method GET ?body=&outTradeNo=&totalFee=&openid=&attach=
   */
  async createJsapiPayment(req, res) {
    try {
      const { body, outTradeNo, totalFee, openid, attach } = req.query;
      const spbillCreateIp = config.wxPay.spbillCreateIp;

      // v1.7.3：服务端校准金额——以订单实付（用券后）为准，避免前端传错导致多付/少付
      if (outTradeNo && totalFee !== undefined && totalFee !== null && totalFee !== '') {
        const dbOrder = await orderModel.getOrderBySn(outTradeNo);
        if (dbOrder) {
          const expectFee = Math.round(Number(dbOrder.pay_amount ?? dbOrder.total_price) * 100); // 单位：分
          if (Number(totalFee) !== expectFee) {
            console.error('[pay] 支付金额与订单实付不符:', outTradeNo, '传入', totalFee, '应为', expectFee);
            return res.json({
              success: false,
              message: `支付金额与订单金额不一致（应为 ${expectFee} 分），请刷新订单后重试`,
            });
          }
        }
      }

      // 统一下单
      const result = await wechatPay.unifiedOrder({
        body,
        outTradeNo,
        totalFee,
        spbillCreateIp,
        tradeType: 'JSAPI',
        openid,
        attach,
      });

      // 生成前端支付参数
      const jsapiParams = wechatPay.getJsApiParams(result.prepay_id);

      res.json({
        success: true,
        data: {
          prepayId: result.prepay_id,
          paymentParams: jsapiParams,
        },
      });
    } catch (error) {
      console.error('创建支付失败:', error);
      res.json({
        success: false,
        message: error.message,
      });
    }
  }

  /**
   * APP支付下单
   * @method POST body: { body, outTradeNo, totalFee, attach }
   */
  async createAppPayment(req, res) {
    try {
      const { body, outTradeNo, totalFee, attach } = req.body;
      const spbillCreateIp = config.wxPay.spbillCreateIp;

      const result = await wechatPay.unifiedOrder({
        body,
        outTradeNo,
        totalFee,
        spbillCreateIp,
        tradeType: 'APP',
        attach,
      });

      const appParams = wechatPay.getAppParams(result.prepay_id);

      res.json({
        success: true,
        data: appParams,
      });
    } catch (error) {
      console.error('创建APP支付失败:', error);
      res.json({
        success: false,
        message: error.message,
      });
    }
  }

  /**
   * 支付结果通知处理（微信回调，XML 报文）
   *
   * 处理顺序：验签 → 订单存在性 → 金额核验 → 落库（幂等）→ 企微通知 → 应答
   * 应答规则：处理成功返回 SUCCESS（停止微信重推）；签名/系统错误返回 FAIL（微信按 15s/1m/…重推）
   */
  handlePaymentNotify(req, res) {
    let xmlData = '';

    req.on('data', (chunk) => {
      xmlData += chunk;
    });

    req.on('end', async () => {
      const replyFail = (msg) => {
        res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
        res.end(wechatPay.buildXml({ return_code: 'FAIL', return_msg: msg }));
      };
      const replySuccess = () => {
        res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
        res.end(wechatPay.buildXml({ return_code: 'SUCCESS', return_msg: 'OK' }));
      };

      if (!xmlData) {
        return replyFail('无报文');
      }

      try {
        const result = await wechatPay.parseXml(xmlData);

        // 1. 验签
        if (!wechatPay.verifySign(result)) {
          console.error('[pay-callback] 验签失败:', result.out_trade_no);
          return replyFail('签名失败');
        }

        if (result.return_code !== 'SUCCESS') {
          // 通信失败等场景：应答 SUCCESS 停止无意义重推，等待后续通知
          console.warn('[pay-callback] return_code FAIL:', result.return_msg);
          return replySuccess();
        }

        if (result.result_code !== 'SUCCESS') {
          // 支付失败通知：应答 SUCCESS 停止重推，订单保持待支付
          console.warn('[pay-callback] 支付失败:', result.out_trade_no, result.err_code, result.err_code_des);
          return replySuccess();
        }

        console.log('[pay-callback] 支付成功:', {
          transactionId: result.transaction_id,
          outTradeNo: result.out_trade_no,
          totalFee: result.total_fee,
          timeEnd: result.time_end,
        });

        // 2. 订单存在性核验
        const order = await orderModel.getOrderBySn(result.out_trade_no);
        if (!order) {
          console.error('[pay-callback] 订单不存在:', result.out_trade_no);
          return replyFail('订单不存在');
        }

        // 3. 金额核验（单位：分）
        // v1.7.3：有优惠券时以实付 pay_amount 为准；历史订单 pay_amount 已回填为 total_price，口径不变
        const expectFee = Math.round(Number(order.pay_amount ?? order.total_price) * 100);
        if (Number(result.total_fee) !== expectFee) {
          console.error('[pay-callback] 金额不一致:', result.out_trade_no, '期望', expectFee, '实付', result.total_fee);
          return replyFail('金额不一致');
        }

        // 4. 幂等落库（已支付的重复通知 affectedRows=0，直接应答成功）
        const affected = await orderModel.markOrderPaid(result.out_trade_no, result.transaction_id, result.time_end);
        if (affected === -1) {
          return replyFail('系统异常'); // DB 错误，让微信重推
        }
        if (affected === 0) {
          console.log('[pay-callback] 订单已支付，幂等跳过:', result.out_trade_no);
        }

        // 4.1 v1.7.9：写支付流水（幂等 upsert，重复通知不会产生重复流水）
        // 流水写入失败**不影响**应答——订单状态已落库，流水可在后台点「同步」补回来
        try {
          await payModel.savePayRecord(payModel.buildPayRecordFromPay(order, result, 'callback'));
        } catch (e) {
          console.error('[pay-callback] 支付流水写入失败:', result.out_trade_no, e.message);
        }

        // 4.2 v1.7.21：腾讯广告 PURCHASE 转化回传（异步，不阻塞应答）
        // 仅对「有广告归因 click_id」的订单回传；金额用实付 pay_amount（分）
        // 必须在 affected===1（首次支付成功）时才回传，避免重复通知重复上报（日志表也有 outer_action_id 兜底）
        if (affected === 1 && order.ad_click_id) {
          ads.reportPurchase({
            orderSn: result.out_trade_no,
            clickId: order.ad_click_id,
            openid: null, // 点击归因优先用 click_id，无需 openid
            payAmount: order.pay_amount ?? order.total_price,
            actionTime: Math.floor(Date.now() / 1000),
          }).catch((e) => {
            console.error('[pay-callback] 广告转化回传失败（不影响支付）:', result.out_trade_no, e.message);
          });
        }

        // 5. 企微通知员工（新订单）
        work.workSendMsgMiniProgram(
          config.workWx.notifyUserid,
          config.wx.appid,
          config.workWx.miniprogramPage,
          '订单通知',
          '有一笔新订单',
          [{ key: '订单号', value: result.out_trade_no }]
        );

        // （v1.7.14：订阅消息触发点已移至后台订单状态变更——已取车/已还车，支付成功不再发送）

        replySuccess();
      } catch (error) {
        console.error('[pay-callback] 处理异常:', error);
        replyFail('处理失败');
      }
    });
  }

  /**
   * 查询订单
   * @method GET ?outTradeNo=&transactionId=
   */
  async queryOrder(req, res) {
    try {
      const { outTradeNo, transactionId } = req.query;

      const result = await wechatPay.orderQuery({
        outTradeNo,
        transactionId,
      });

      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      console.error('查询订单失败:', error);
      res.json({
        success: false,
        message: error.message,
      });
    }
  }

  /**
   * 小程序端：取消订单并退款（v1.6.11）
   * @method POST body/query: { orderSn, uid }
   *
   * 与后台退款的区别：**校验订单状态**——仅「已支付 + 未取车」的订单可退
   * 退款成功后 pay_status=2（已退款）、order_status=4（已取消）
   */
  async cancelRefund(req, res) {
    const { orderSn, uid } = { ...req.query, ...(req.body || {}) };
    if (!orderSn || !uid) {
      return res.json({ code: 400, msg: '缺少参数：orderSn 或 uid' });
    }

    const order = await orderModel.getOrderBySn(orderSn);
    if (!order) {
      return res.json({ code: 404, msg: '订单不存在' });
    }
    if (Number(order.uid) !== Number(uid)) {
      return res.json({ code: 403, msg: '无权操作该订单' });
    }
    // 状态口径先行校验（可读错误优先于微信侧报错）
    if (Number(order.pay_status) !== 1) {
      const msg =
        Number(order.pay_status) === 0
          ? '订单未支付，无需退款'
          : Number(order.pay_status) === 2
          ? '订单已退款'
          : '订单支付状态异常，请联系客服';
      return res.json({ code: 400, msg });
    }
    if (Number(order.order_status) !== 0) {
      return res.json({ code: 400, msg: '订单当前状态不支持自助取消，请联系客服' });
    }

    // v1.7.16：按取消服务费规则计算（>48h 免费 / 24~48h 收50% / <=24h 收100%）
    let fee;
    try {
      fee = calcCancelFee(order.pickup_time, order.pay_amount);
    } catch (e) {
      return res.json({ code: 400, msg: e.message });
    }

    try {
      if (fee.level === 'full') {
        // 扣全额服务费、零退款：不调微信退款（无退款流水），pay_status 保持 1，订单转已取消
        const affected = await orderModel.markOrderCancelledNoRefund(orderSn, fee.cancel_fee);
        if (affected === 0) {
          return res.json({ code: 400, msg: '订单状态已变化，请刷新后重试' });
        }
        if (affected === -1) {
          return res.json({ code: 500, msg: '取消失败，请稍后重试' });
        }
        console.log('[cancel] 全额服务费取消:', orderSn, '服务费', fee.cancel_fee);
        return res.json({
          code: 200,
          msg: `订单已取消，收取服务费 ￥${fee.cancel_fee}，不退款`,
          result: { cancel_fee: fee.cancel_fee, refund_fee: 0 },
        });
      }

      // 免费 / 50%：走微信退款（部分退款金额已按分对齐，退款+服务费恒等于实付）
      const result = await refundService.refundOrder(order, {
        refundFee: fee.refund_fee,
        cancelFee: fee.cancel_fee,
        refundDesc: fee.level === 'free' ? '用户取消订单（免费取消）' : '用户取消订单（收取50%服务费）',
      });
      console.log('[refund] 用户退款成功:', orderSn, '退款', result.refundFee, '服务费', fee.cancel_fee);
      const msg = fee.level === 'free'
        ? `取消成功，已全额退款 ￥${result.refundFee}`
        : `取消成功，已收取服务费 ￥${fee.cancel_fee}，退款 ￥${result.refundFee}`;
      res.json({
        code: 200,
        msg,
        result: { cancel_fee: fee.cancel_fee, refund_fee: result.refundFee },
      });
    } catch (error) {
      console.error('[refund] 用户退款失败:', orderSn, error.message);
      res.json({ code: 500, msg: `退款失败：${error.message}` });
    }
  }

  /**
   * v1.7.16：取消费用预览（小程序端取消前弹窗展示）
   * @method GET query: { orderSn, uid }
   * @returns {code:200, result:{cancel_fee, refund_fee, cancel_hours, rule_text, cancellable, reason?}}
   */
  async getCancelFee(req, res) {
    const { orderSn, uid } = { ...req.query, ...(req.body || {}) };
    if (!orderSn || !uid) {
      return res.json({ code: 400, msg: '缺少参数：orderSn 或 uid' });
    }
    const order = await orderModel.getOrderBySn(orderSn);
    if (!order) {
      return res.json({ code: 404, msg: '订单不存在' });
    }
    if (Number(order.uid) !== Number(uid)) {
      return res.json({ code: 403, msg: '无权操作该订单' });
    }
    if (Number(order.pay_status) !== 1 || Number(order.order_status) !== 0) {
      return res.json({
        code: 200,
        result: { cancellable: false, reason: '当前订单状态不支持自助取消' },
      });
    }
    try {
      const fee = calcCancelFee(order.pickup_time, order.pay_amount);
      res.json({ code: 200, result: { cancellable: true, ...fee } });
    } catch (e) {
      res.json({ code: 400, msg: e.message });
    }
  }

  // v1.6.11 已删除原 applyRefund（微信退款裸透传，不校验状态且退款后不改订单状态，存在资金与状态不一致风险）。
  // 退款统一入口：小程序端 POST /cancelRefund、管理端 POST /admin-api/orders/:id/refund。
  // 若后续发现确有调用方，重新编写时应复用 src/services/refund.service.js 以保证「退款成功才落库」的口径一致。
}

module.exports = new PaymentController();
