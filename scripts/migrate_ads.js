/**
 * v1.7.21 腾讯广告 OCPX 转化回传：归因表 + 回传日志表 + 订单点击 ID 快照列（幂等）
 *
 * 背景：小程序投放腾讯广告，付费成功后回传 PURCHASE 给腾讯用于 oCPX 模型学习。
 *       - pp_ad_attribution：点击归因（uid ↔ click_id ↔ openid），首次注册时落库
 *       - pp_ad_conversion_log：回传审计日志（去重、失败重试、排查）
 *       - pp_order.ad_click_id：下单时快照归因，支付回调据此回传（避免依赖注册时序）
 *
 * 安全设计：① 全程幂等：表/列存在则跳过，可重复执行
 *           ② SET NAMES utf8mb4，中文 COMMENT 不乱码
 *           ③ 末尾校验输出表/列结构与样例
 *
 * 用法：node scripts/migrate_ads.js
 *       （注意 .env 直连生产库，执行前确认目标库）
 */
const MySQL = require('../src/utils/mysql');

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

    // 1. 点击归因表
    if (!(await hasTable(db, 'pp_ad_attribution'))) {
      await db.query(`
        CREATE TABLE pp_ad_attribution (
          id          INT(10) NOT NULL AUTO_INCREMENT,
          uid         INT(10) DEFAULT NULL COMMENT '庞派用户ID（注册后回填；首次未注册时可为空）',
          openid      VARCHAR(64) DEFAULT NULL COMMENT '微信 openid（未注册时以此识别用户）',
          click_id    VARCHAR(64) NOT NULL COMMENT '腾讯广告点击ID：gdt_vid(微信流量)/qz_gdt(其他)',
          channel     VARCHAR(16) NOT NULL DEFAULT 'TENCENT' COMMENT '渠道：固定 TENCENT',
          create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          update_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          KEY idx_uid (uid),
          KEY idx_openid (openid),
          KEY idx_click_id (click_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='腾讯广告点击归因表'
      `);
      console.log('✓ 已建表 pp_ad_attribution');
    } else {
      console.log('· pp_ad_attribution 已存在，跳过');
    }

    // 2. 转化回传日志表
    if (!(await hasTable(db, 'pp_ad_conversion_log'))) {
      await db.query(`
        CREATE TABLE pp_ad_conversion_log (
          id              INT(10) NOT NULL AUTO_INCREMENT,
          order_sn        VARCHAR(32) NOT NULL COMMENT '订单号',
          action_type     VARCHAR(32) NOT NULL DEFAULT 'PURCHASE' COMMENT '转化目标：PURCHASE',
          outer_action_id VARCHAR(64) NOT NULL COMMENT '去重标识（订单号）',
          click_id        VARCHAR(64) DEFAULT NULL COMMENT '归因点击ID',
          value_cent      INT(11) DEFAULT NULL COMMENT '回传金额（实付×100，单位分）',
          status          TINYINT NOT NULL DEFAULT 0 COMMENT '回传状态：0待回传 1成功 2失败',
          retry_count     INT(11) NOT NULL DEFAULT 0 COMMENT '重试次数',
          response        TEXT COMMENT '腾讯应答原文（成功/失败均记录）',
          error_msg       VARCHAR(255) DEFAULT NULL COMMENT '失败原因',
          create_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          update_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uk_outer (action_type, outer_action_id),
          KEY idx_order_sn (order_sn),
          KEY idx_status (status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='腾讯广告转化回传日志表'
      `);
      console.log('✓ 已建表 pp_ad_conversion_log');
    } else {
      console.log('· pp_ad_conversion_log 已存在，跳过');
    }

    // 3. pp_order 加 ad_click_id 快照列
    if (!(await hasColumn(db, 'pp_order', 'ad_click_id'))) {
      await db.query("ALTER TABLE pp_order ADD COLUMN ad_click_id VARCHAR(64) DEFAULT NULL COMMENT '腾讯广告点击ID快照（下单时归因，支付回调据此回传，v1.7.21）' AFTER coupon_sn");
      console.log('✓ 已加列 pp_order.ad_click_id');
    } else {
      console.log('· pp_order.ad_click_id 已存在，跳过');
    }

    // 4. 校验输出
    const tables = await db.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('pp_ad_attribution','pp_ad_conversion_log')`
    );
    console.log('\n广告相关表：', tables.map((t) => t.TABLE_NAME).join(', '));
    const col = await db.query("SHOW COLUMNS FROM pp_order LIKE 'ad_click_id'");
    console.log('pp_order.ad_click_id：', col.length ? col[0].Type : '缺失');
    console.log('\n迁移完成');
  } finally {
    db.close();
  }
}

main().catch((e) => { console.error('迁移失败:', e.message); process.exit(1); });
