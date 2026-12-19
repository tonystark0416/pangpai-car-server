/**
 * 车辆分类数据访问层（v1.7.20）
 * 单分类：pp_car.category_id 关联 pp_car_category.id
 */
const MySQL = require('../utils/mysql.js');

/** 分类列表；传 status 可按上下架过滤（C 端只取上架） */
async function listCategories({ status } = {}) {
  const db = new MySQL();
  const conditions = [];
  const params = [];
  if (status !== undefined && status !== '' && status !== null) {
    conditions.push('status = ?');
    params.push(Number(status));
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  try {
    return await db.query(`SELECT * FROM pp_car_category ${where} ORDER BY sort ASC, id ASC`, params);
  } finally {
    db.close();
  }
}

async function getCategory(id) {
  const db = new MySQL();
  try {
    const rows = await db.query('SELECT * FROM pp_car_category WHERE id = ?', [id]);
    return rows[0] || null;
  } finally {
    db.close();
  }
}

async function getCategoryByName(name) {
  const db = new MySQL();
  try {
    const rows = await db.query('SELECT * FROM pp_car_category WHERE name = ?', [name]);
    return rows[0] || null;
  } finally {
    db.close();
  }
}

async function createCategory({ name, sort, status }) {
  const db = new MySQL();
  try {
    const res = await db.query(
      'INSERT INTO pp_car_category (name, sort, status) VALUES (?, ?, ?)',
      [name, sort === undefined || sort === null || sort === '' ? 100 : Number(sort), status === undefined || status === null ? 1 : Number(status)]
    );
    return res.insertId;
  } finally {
    db.close();
  }
}

async function updateCategory(id, { name, sort, status }) {
  const db = new MySQL();
  try {
    const res = await db.query(
      'UPDATE pp_car_category SET name = ?, sort = ?, status = ? WHERE id = ?',
      [
        name,
        sort === undefined || sort === null || sort === '' ? 100 : Number(sort),
        status === undefined || status === null ? 1 : Number(status),
        id,
      ]
    );
    return res.affectedRows;
  } finally {
    db.close();
  }
}

/** 有车辆引用则拒绝删除，返回 -1（参照车辆删除逻辑） */
async function deleteCategory(id) {
  const db = new MySQL();
  try {
    const [{ refs }] = await db.query('SELECT COUNT(*) AS refs FROM pp_car WHERE category_id = ?', [id]);
    if (refs > 0) return -1;
    const res = await db.query('DELETE FROM pp_car_category WHERE id = ?', [id]);
    return res.affectedRows;
  } finally {
    db.close();
  }
}

module.exports = {
  listCategories,
  getCategory,
  getCategoryByName,
  createCategory,
  updateCategory,
  deleteCategory,
};
