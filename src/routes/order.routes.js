/**
 * 订单路由
 */
const express = require('express');
const asyncHandler = require('../middlewares/asyncHandler');
const orderController = require('../controllers/order.controller');

const router = express.Router();

// 创建订单
router.post('/createOrder', asyncHandler(orderController.createOrder));

// 分页查询订单列表
router.get('/getOrderList', asyncHandler(orderController.getOrderList));

// 查询订单详情
router.get('/getOrderDetail', asyncHandler(orderController.getOrderDetail));

// 查询订单退款记录（v1.7.18 新增，C 端只读，按 uid 校验归属）
router.get('/getOrderPayRecords', asyncHandler(orderController.getOrderPayRecords));

// 取消订单（v1.6.16，仅未支付订单；已支付请走 /cancelRefund）
router.post('/cancelOrder', asyncHandler(orderController.cancelOrder));

module.exports = router;
