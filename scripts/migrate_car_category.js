/**
 * v1.7.20 车辆分类：新建 pp_car_category 表 + pp_car 加 category_id + seed 5 个初始分类
 *
 * 背景：小程序首页需要按车型分类筛选（跑车/SUV/轿车/MPV/豪华轿车），
 *       分类需可在后台维护，故建独立分类表并在车辆表挂 category_id（单分类）。
 *
 * 安全设计：① 加列前先备份 pp_car 到 pp_car_bak_<STAMP>（库内快照，确认无误后离线导出再 DROP）
 *           ② 全程幂等：表/列存在则跳过，seed 用 INSERT IGNORE 靠唯一键去重，可重复执行
 *           ③ 中文 COMMENT 前 SET NAMES utf8mb4，避免乱码
 *
 * 用法：node scripts/migrate_car_category.js
 *       （注意 .env 直连生产库，执行前确认目标库）
 */
const MySQL = require('../src/utils/mysql');

const STAMP = new Date().toISOString().slice(0, 10).replace(/-/g, '');

// 初始分类（sort 越小越靠前，小程序 tab 顺序以此为准）
const SEED_CATEGORIES = [
  { name: '跑车', sort: 10 },
  { name: 'SUV', sort: 20 },
  { name: '轿车', sort: 30 },
  { name: 'MPV', sort: 40 },
  { name: '豪华轿车', sort: 50 },
];

async function hasTable(db, table) {
  const rows = await db.query(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  );
  return Number(rows[0].n) > 0;
}

async function hasColumn(db, table, col) {
  const rows = await db.query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, col]
  );
  return Number(rows[0].n) > 0;
}

async function main() {
  const db = new MySQL();
  try {
    await db.query('SET NAMES utf8mb4');

    // 1. 新建分类表（含 name 唯一键，供 seed 幂等去重）
    if (!(await hasTable(db, 'pp_car_category'))) {
      await db.query(`
        CREATE TABLE pp_car_category (
          id          INT(10) NOT NULL AUTO_INCREMENT,
          name        VARCHAR(50) NOT NULL COMMENT '分类名称，如 跑车/SUV/轿车/MPV/豪华轿车',
          sort        INT NOT NULL DEFAULT 100 COMMENT '排序值，越小越靠前（小程序 tab 顺序）',
          status      TINYINT NOT NULL DEFAULT 1 COMMENT '状态：1上架 0下架，仅上架分类在小程序展示',
          create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          update_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uk_name (name)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='车辆分类表'
      `);
      console.log('✓ 已建表 pp_car_category');
    } else {
      console.log('· pp_car_category 已存在，跳过建表');
    }

    // 2. 备份 pp_car（加列前快照，幂等）
    const bak = `pp_car_bak_${STAMP}`;
    if (!(await hasTable(db, bak))) {
      await db.query(`CREATE TABLE ${bak} AS SELECT * FROM pp_car`);
      console.log(`✓ 已备份 pp_car -> ${bak}`);
    } else {
      console.log(`· 备份表 ${bak} 已存在，跳过`);
    }

    // 3. pp_car 加 category_id
    if (!(await hasColumn(db, 'pp_car', 'category_id'))) {
      await db.query("ALTER TABLE pp_car ADD COLUMN category_id INT(10) DEFAULT NULL COMMENT '车辆分类ID，关联 pp_car_category.id，NULL=未分类' AFTER sort");
      console.log('✓ 已加列 pp_car.category_id');
    } else {
      console.log('· pp_car.category_id 已存在，跳过');
    }

    // 4. seed 初始分类（INSERT IGNORE + 唯一键，重跑不会重复）
    for (const c of SEED_CATEGORIES) {
      const res = await db.query('INSERT IGNORE INTO pp_car_category (name, sort) VALUES (?, ?)', [c.name, c.sort]);
      console.log(`  ${res.affectedRows ? '✓' : '·'} 分类「${c.name}」${res.affectedRows ? '已插入' : '已存在'}`);
    }

    // 5. 校验输出
    const cats = await db.query('SELECT id, name, sort, status FROM pp_car_category ORDER BY sort ASC, id ASC');
    console.log('\n分类表当前内容：');
    cats.forEach((c) => console.log(`  #${c.id} ${c.name} (sort=${c.sort}, status=${c.status})`));
    const col = await db.query("SHOW COLUMNS FROM pp_car LIKE 'category_id'");
    console.log(`\npp_car.category_id：${col.length ? col[0].Type : '缺失'}`);
    console.log('\n迁移完成');
  } finally {
    db.close();
  }
}

main().catch((e) => { console.error('迁移失败:', e.message); process.exit(1); });
