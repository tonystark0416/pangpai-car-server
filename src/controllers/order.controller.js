/**
 * 订单控制器
 */
const order = require('../models/order.model');
const payModel = require('../models/pay.model');
const couponModel = require('../models/coupon.model');
const pricing = require('../services/pricing.service');
const couponService = require('../services/coupon.service');
const { validateContactPhone } = require('../utils/validate');

/**
 * 创建订单接口
 * v1.6.12：服务器端重新计价——天数/金额以服务端为准，前端传价仅作为选项（保险、司机）输入
 * v1.7.3：支持使用一张优惠券（checkOutArray.coupon_sn），服务端校验后核销并落库实付金额
 * @method POST body: { checkOutArray: {...结算结果} }
 */
async function createOrder(req, res) {
  const data = req.body;
  if (!data || !data.checkOutArray || !data.checkOutArray.uid) {
    return res.status(400).json({ code: 400, msg: '参数缺失：缺少 checkOutArray 或 uid' });
  }

  const c = data.checkOutArray;

  // ⓪ 联系人手机号：**提交订单必填**（v1.7.3 强校验）
  //    此前无任何校验，前端未填时会把空值 / "undefined" 直接落库（历史 45 单中 35 单为空号）
  const phoneCheck = validateContactPhone(c.contact_phone);
  if (!phoneCheck.ok) {
    return res.status(400).json({ code: 400, msg: phoneCheck.msg });
  }
  c.contact_phone = phoneCheck.phone; // 统一落库为规范化后的 11 位号码

  // ① 先按「不用券」算原价：默认不使用优惠券，且需要原价来判断券的金额门槛
  let price;
  try {
    price = await pricing.calcOrderPrice({
      carId: c.data && c.data.id,
      pickUpTime: c.pickUpTime,
      returnTime: c.returnTime,
      insuranceLevel: c.insurance_level, // v1.6.18：保险档位（l1/l2），缺省低档
      insurancePrice: c.server_day_price, // 旧字段，仅用于推断档位
      driverPrice: c.driver_price,
    });
  } catch (error) {
    if (pricing.isPriceError(error)) {
      return res.status(400).json({ code: 400, msg: error.message });
    }
    throw error;
  }

  // ② 传了券码才校验（与 /checkout 同一套口径，含「订单金额 > 券面额」门槛）
  let check = { ok: true, coupon: null };
  if (c.coupon_sn) {
    check = await couponService.resolveCouponForOrder({
      uid: c.uid,
      couponSn: c.coupon_sn,
      carId: c.data && c.data.id,
      orderAmount: price.total_price,
    });
    if (!check.ok) {
      return res.status(400).json({ code: 400, msg: check.msg });
    }
    // ③ 带券重算实付金额
    price = await pricing.calcOrderPrice({
      carId: c.data && c.data.id,
      pickUpTime: c.pickUpTime,
      returnTime: c.returnTime,
      insuranceLevel: c.insurance_level,
      insurancePrice: c.server_day_price,
      driverPrice: c.driver_price,
      coupon: check.coupon,
    });
  }

  // v1.7.3：券抵扣后金额为 0 暂不支持（微信支付不接受 0 元下单），拦截并返还券
  if (check.coupon && Number(price.pay_amount) <= 0) {
    await couponModel.revertCoupon(check.coupon.coupon_sn);
    return res.status(400).json({ code: 400, msg: '优惠券抵扣后应付金额为 0，暂不支持 0 元订单，请更换优惠券或调整订单' });
  }

  // 券码先行核销需要订单号，故此处预先生成（同一订单号贯穿「核销券 + 建单」两步）
  const orderSn = order.genOrderSn();
  if (check.coupon) {
    const affected = await couponModel.useCoupon(check.coupon.coupon_sn, orderSn);
    if (affected !== 1) {
      // 并发场景：券在校验与核销之间被别的订单占用
      return res.status(400).json({ code: 400, msg: '优惠券已被使用，请重新选择' });
    }
    console.log(`[order] 优惠券已核销：${check.coupon.coupon_sn} → ${orderSn}，抵扣 ￥${price.discount_price}`);
  }

  const result = await order.createOrder(data, price, orderSn);
  // v1.6.8：车辆不存在/已下架时拒绝下单（模型层返回约定见 order.model.createOrder）
  if (result === -2) {
    if (check.coupon) await couponModel.revertCoupon(check.coupon.coupon_sn);
    return res.status(400).json({ code: 400, msg: '车辆不存在，无法下单' });
  }
  if (result === -3) {
    if (check.coupon) await couponModel.revertCoupon(check.coupon.coupon_sn);
    return res.status(400).json({ code: 400, msg: '该车辆已下架，暂不可预订' });
  }
  if (!result) {
    // 建单失败要把券还给用户，避免「券没了、单也没成」
    if (check.coupon) await couponModel.revertCoupon(check.coupon.coupon_sn);
    return res.status(500).json({ code: 500, msg: '订单创建失败' });
  }
  res.json({ message: '数据接收成功', result });
}

/**
 * 分页查询订单列表接口
 * @method GET ?uid=&pageNumber=
 */
/**
 * 分页查询订单列表接口
 * v1.6.17：新增可选筛选 pay_status / order_status（支持逗号分隔多值，非法值忽略）
 * @method GET ?uid=&pageNumber=&pay_status=&order_status=
 */
async function getOrderList(req, res) {
  const { uid, pageNumber, pay_status, order_status } = req.query;
  const result = await order.getOrderList(uid, pageNumber, { pay_status, order_status });
  // result 为 -1（页码为 0）或空列表时都按「无订单数据」返回，保持与旧版一致
  if (result && result.list && result.list.length) {
    res.json({
      code: 200,
      result: result.list,
      // v1.6.17 新增（可选字段，不影响老版本只取 result 的写法）
      total: result.total,
      page: Number(pageNumber) || 1,
      pageSize: 10,
    });
  } else {
    res.json({ code: 201, msg: '无订单数据' });
  }
}

/**
 * 查询订单详情接口
 * @method GET ?orderSn=&uid=
 */
async function getOrderDetail(req, res) {
  const { orderSn, uid } = req.query;
  const result = await order.getOrderDetail(orderSn, uid);
  if (result) {
    res.json({ code: 200, result });
  } else {
    res.json({ code: 201, msg: '无订单数据' });
  }
}

/**
 * 查询订单退款记录（v1.7.18 新增，C 端只读）
 * @method GET ?orderSn=&uid=
 * 归属校验：order_sn + uid 必须匹配，防止越权看他人资金流水；
 * 只返回安全字段（类型/金额/状态/时间/来源），不吐 raw / 微信单号等原文。
 */
async function getOrderPayRecords(req, res) {
  const { orderSn, uid } = req.query;
  if (!orderSn || !uid) {
    return res.json({ code: 400, msg: '缺少参数：orderSn 或 uid' });
  }
  const orderInfo = await order.getOrderBySn(orderSn);
  if (!orderInfo || String(orderInfo.uid) !== String(uid)) {
    return res.json({ code: 403, msg: '无权查看该订单的退款记录' });
  }
  const rows = await payModel.listByOrderSn(orderSn);
  // 只保留退款流水，字段白名单；倒序（最新在前）
  const refunds = rows
    .filter((r) => Number(r.record_type) === 2)
    .map((r) => ({
      amount: Number(r.amount),
      status: r.status,
      status_text: r.status_text,
      source_text: r.source_text,
      // 时间统一格式化为东八区 YYYY-MM-DD HH:mm:ss（不吐 ISO UTC 串给前端）
      time_text: r.trade_time || r.create_time
        ? new Date(r.trade_time || r.create_time).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 19)
        : '',
    }))
    .reverse();
  const refundedTotal = Number(refunds
    .filter((r) => r.status === 'SUCCESS')
    .reduce((sum, r) => sum + r.amount, 0).toFixed(2));
  res.json({ code: 200, result: { refunds, refunded_total: refundedTotal } });
}

/**
 * 取消订单（v1.6.16，仅用于**未支付**订单，不涉及资金）
 *
 * 与 POST /cancelRefund 的分工：
 *   - 未支付 → 本接口，只把订单置为「已取消」
 *   - 已支付 → /cancelRefund，走微信退款并置「已退款 + 已取消」
 *
 * @method POST body/query: { orderSn, uid }
 */
async function cancelOrder(req, res) {
  const { orderSn, uid } = { ...req.query, ...(req.body || {}) };
  if (!orderSn || !uid) {
    return res.json({ code: 400, msg: '缺少参数：orderSn 或 uid' });
  }

  const orderInfo = await order.getOrderBySn(orderSn);
  if (!orderInfo) {
    return res.json({ code: 404, msg: '订单不存在' });
  }
  if (Number(orderInfo.uid) !== Number(uid)) {
    return res.json({ code: 403, msg: '无权操作该订单' });
  }

  // 已支付订单必须走退款出口，避免「钱没退、单却取消了」
  if (Number(orderInfo.pay_status) !== 0) {
    const msg =
      Number(orderInfo.pay_status) === 1
        ? '订单已支付，请走退款流程 /cancelRefund'
        : '订单已退款，无需取消';
    return res.json({ code: 400, msg });
  }
  if (Number(orderInfo.order_status) === 4) {
    return res.json({ code: 400, msg: '订单已取消' });
  }
  if (Number(orderInfo.order_status) !== 0) {
    return res.json({ code: 400, msg: '订单已取车，无法取消，请联系客服' });
  }

  const affected = await order.cancelUnpaidOrder(orderSn, uid);
  if (affected === 1) {
    console.log('[order] 用户取消未支付订单成功:', orderSn);
    return res.json({ code: 200, msg: '订单已取消', result: { order_sn: orderSn, order_status: 4 } });
  }
  if (affected === 0) {
    return res.json({ code: 400, msg: '订单状态已变化，请刷新后重试' });
  }
  return res.json({ code: 500, msg: '取消订单失败，请稍后重试' });
}

module.exports = {
  createOrder,
  getOrderList,
  getOrderDetail,
  getOrderPayRecords,
  cancelOrder,
};
