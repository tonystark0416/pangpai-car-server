/**
 * 车辆路由
 */
const express = require('express');
const asyncHandler = require('../middlewares/asyncHandler');
const carController = require('../controllers/car.controller');

const router = express.Router();

// 车辆分类列表（小程序首页 tab，v1.7.20）
router.get('/getCarCategories', asyncHandler(carController.getCategoryList));

// 车辆分页列表（支持 categoryId 筛选，v1.7.20）
router.get('/getCarList', asyncHandler(carController.getCarList));

// 车辆详情（v1.7.5：uid 选填，传了才算券后价）
router.get('/getCarInfo', asyncHandler(carController.getCarInfo));

module.exports = router;
