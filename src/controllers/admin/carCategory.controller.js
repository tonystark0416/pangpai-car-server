/**
 * 管理后台：车辆分类管理（v1.7.20）
 */
const carCategoryModel = require('../../models/carCategory.model');

async function list(req, res) {
  const { status } = req.query;
  const list = await carCategoryModel.listCategories({ status });
  res.json({ code: 0, data: { list } });
}

function validate(cat) {
  const name = String(cat.name || '').trim();
  if (!name) return '缺少必填字段：name';
  if (name.length > 50) return '分类名称不能超过 50 字';
  if (cat.sort !== undefined && cat.sort !== null && cat.sort !== '') {
    const sort = Number(cat.sort);
    if (!Number.isInteger(sort) || sort < 1 || sort > 10000) {
      return '排序值必须为 1~10000 之间的整数';
    }
  }
  if (cat.status !== undefined && cat.status !== null && cat.status !== '') {
    if (![0, 1, '0', '1'].includes(cat.status)) {
      return '上下架状态只能为 1（上架）或 0（下架）';
    }
  }
  return null;
}

async function create(req, res) {
  const cat = req.body || {};
  const err = validate(cat);
  if (err) return res.json({ code: 400, msg: err });
  const dup = await carCategoryModel.getCategoryByName(String(cat.name).trim());
  if (dup) return res.json({ code: 400, msg: '分类名称已存在' });
  const id = await carCategoryModel.createCategory(cat);
  res.json({ code: 0, data: { id } });
}

async function update(req, res) {
  const cat = req.body || {};
  const err = validate(cat);
  if (err) return res.json({ code: 400, msg: err });
  const dup = await carCategoryModel.getCategoryByName(String(cat.name).trim());
  if (dup && Number(dup.id) !== Number(req.params.id)) {
    return res.json({ code: 400, msg: '分类名称已存在' });
  }
  const affected = await carCategoryModel.updateCategory(req.params.id, cat);
  if (!affected) return res.json({ code: 404, msg: '分类不存在' });
  res.json({ code: 0 });
}

async function remove(req, res) {
  const affected = await carCategoryModel.deleteCategory(req.params.id);
  if (affected === -1) {
    return res.json({ code: 400, msg: '该分类下存在车辆，不允许删除' });
  }
  if (!affected) return res.json({ code: 404, msg: '分类不存在' });
  res.json({ code: 0 });
}

module.exports = { list, create, update, remove };
