/**
 * 管理后台：车辆管理
 */
const adminModel = require('../../models/admin.model');
const carService = require('../../services/car.service');

async function list(req, res) {
  const { page, pageSize, keyword, status, categoryId } = req.query;
  const data = await adminModel.getCarList({ page, pageSize, keyword, status, categoryId });
  // v1.7.6：列表也返回归一化后的轮播图/标签/配置，避免前端拿到 null 还要自己兜底
  data.list = (data.list || []).map(carService.decorateCar);
  res.json({ code: 0, data });
}

/**
 * v1.7.6：归一化详情页三个字段
 * 只对**显式传入**的字段做处理（保持与 model 层「动态更新」一致的语义）
 */
function normalizeDetail(car) {
  const out = { ...car };
  if (Object.prototype.hasOwnProperty.call(car, 'images')) {
    out.images = carService.normalizeImages(car.images);
  }
  if (Object.prototype.hasOwnProperty.call(car, 'tags')) {
    out.tags = carService.normalizeTags(car.tags);
  }
  if (Object.prototype.hasOwnProperty.call(car, 'config')) {
    out.config = carService.normalizeConfig(car.config);
  }
  // 约定：**轮播图第 1 张即列表与详情的主图**，自动同步给 image_url，
  // 避免运营换了首图但列表页还是旧图
  if (Array.isArray(out.images) && out.images.length) {
    out.image_url = out.images[0];
  }
  return out;
}

function validate(car) {
  const required = ['car_name', 'image_url', 'day_price'];
  for (const field of required) {
    if (!car[field]) {
      return `缺少必填字段：${field}`;
    }
  }
  if (Number.isNaN(Number(car.day_price)) || Number(car.day_price) < 0) {
    return '日租金必须为非负数字';
  }
  if (car.promotion_day_price && (Number.isNaN(Number(car.promotion_day_price)) || Number(car.promotion_day_price) < 0)) {
    return '促销价必须为非负数字';
  }
  if (car.status !== undefined && car.status !== null && car.status !== '') {
    if (![0, 1, '0', '1'].includes(car.status)) {
      return '上下架状态只能为 1（上架）或 0（下架）';
    }
  }
  if (car.sort !== undefined && car.sort !== null && car.sort !== '') {
    const sort = Number(car.sort);
    if (!Number.isInteger(sort) || sort < 1 || sort > 10000) {
      return '排序值必须为 1~10000 之间的整数';
    }
  }
  // v1.7.20：分类 ID 可为空（未分类），传了必须是正整数
  if (car.category_id !== undefined && car.category_id !== null && car.category_id !== '') {
    const cid = Number(car.category_id);
    if (!Number.isInteger(cid) || cid < 1) {
      return '分类 ID 必须为正整数';
    }
  }
  return null;
}

async function create(req, res) {
  const car = normalizeDetail(req.body || {});
  const err = validate(car);
  if (err) {
    return res.json({ code: 400, msg: err });
  }
  const id = await adminModel.createCar(car);
  res.json({ code: 0, data: { id } });
}

async function update(req, res) {
  const car = normalizeDetail(req.body || {});
  const err = validate(car);
  if (err) {
    return res.json({ code: 400, msg: err });
  }
  const affected = await adminModel.updateCar(req.params.id, car);
  if (!affected) {
    return res.json({ code: 404, msg: '车辆不存在' });
  }
  res.json({ code: 0 });
}

/** 上下架切换：body { status: 1|0 } */
async function updateStatus(req, res) {
  const { status } = req.body || {};
  if (![0, 1, '0', '1'].includes(status)) {
    return res.json({ code: 400, msg: '上下架状态只能为 1（上架）或 0（下架）' });
  }
  const affected = await adminModel.updateCarStatus(req.params.id, status);
  if (!affected) {
    return res.json({ code: 404, msg: '车辆不存在' });
  }
  res.json({ code: 0, msg: Number(status) === 1 ? '已上架' : '已下架' });
}

async function remove(req, res) {
  const affected = await adminModel.deleteCar(req.params.id);
  if (affected === -1) {
    return res.json({ code: 400, msg: '该车辆存在关联订单，不允许删除' });
  }
  if (!affected) {
    return res.json({ code: 404, msg: '车辆不存在' });
  }
  res.json({ code: 0 });
}

module.exports = { list, create, update, updateStatus, remove };
