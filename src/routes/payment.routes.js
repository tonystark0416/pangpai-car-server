/**
 * 支付路由
 */
const express = require('express');
const asyncHandler = require('../middlewares/asyncHandler');
const paymentController = require('../controllers/payment.controller');

const router = express.Router();

// JSAPI（小程序）统一下单
router.get('/getWxPay', asyncHandler(paymentController.createJsapiPayment));

// 微信支付异步回调（XML）
router.post('/wxPayCallback', paymentController.handlePaymentNotify);

// 微信支付查单（管理端）
router.get('/queryWxPayOrder', asyncHandler(paymentController.queryOrder));

// 小程序端：取消订单并退款（v1.6.11，校验订单状态，仅未取车可退；v1.7.16 起按取消服务费规则退款）
router.post('/cancelRefund', asyncHandler(paymentController.cancelRefund));

// 小程序端：取消费用预览（v1.7.16，取消前弹窗展示服务费/退款金额）
router.get('/getCancelFee', asyncHandler(paymentController.getCancelFee));

module.exports = router;
