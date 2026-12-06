/**
 * v1.7.16 订单取消服务费：pp_order 加 cancel_fee / cancel_time 两列（幂等）
 * - cancel_fee  平台服务费（元）；NULL=未收取（正常退款/未取消），0=免费取消
 * - cancel_time 取消（退款/扣费）时间
 * 运行：node scripts/migrate_cancel_fee.js
 */
const path = require('path');
const fs = require('fs');
const MySQL = require('../src/utils/mysql');

async function columnExists(db, table, col) {
  const rows = await db.query(
    `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, col]
  );
  return Number(rows[0].c) > 0;
}

async function main() {
  const db = new MySQL();
  try {
    if (!(await columnExists(db, 'pp_order', 'cancel_fee'))) {
      await db.query('ALTER TABLE pp_order ADD COLUMN cancel_fee DECIMAL(10,2) NULL COMMENT \'平台服务费(元) NULL未收取 0免费取消\' AFTER pay_amount');
      console.log('✓ 已加列 pp_order.cancel_fee');
    } else {
      console.log('· cancel_fee 已存在，跳过');
    }
    if (!(await columnExists(db, 'pp_order', 'cancel_time'))) {
      await db.query("ALTER TABLE pp_order ADD COLUMN cancel_time DATETIME NULL COMMENT '取消时间' AFTER cancel_fee");
      console.log('✓ 已加列 pp_order.cancel_time');
    } else {
      console.log('· cancel_time 已存在，跳过');
    }
    console.log('迁移完成');
  } finally {
    db.close();
  }
}

main().catch((e) => { console.error('迁移失败:', e.message); process.exit(1); });
