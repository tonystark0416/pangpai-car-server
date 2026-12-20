/**
 * 腾讯广告数据访问层（v1.7.21）
 * - 点击归因：pp_ad_attribution（openid/uid ↔ click_id）
 * - 回传日志：pp_ad_conversion_log（去重、审计、失败重试）
 */
const MySQL = require('../utils/mysql.js');

/**
 * 保存点击归因（按 openid 去重：同一微信重复点广告，覆盖为最新 click_id）
 * @returns {number} 1=新插入/已更新，0=无需处理
 */
async function saveAttribution({ openid, clickId, uid }) {
  if (!clickId || !openid) return 0;
  const db = new MySQL();
  try {
    // 先查是否已有该 openid 的归因
    const rows = await db.query('SELECT id FROM pp_ad_attribution WHERE openid = ? ORDER BY id DESC LIMIT 1', [openid]);
    if (rows.length) {
      await db.query(
        'UPDATE pp_ad_attribution SET click_id = ?, channel = ?, uid = COALESCE(?, uid) WHERE id = ?',
        [clickId, 'TENCENT', uid || null, rows[0].id]
      );
      return 1;
    }
    await db.query(
      'INSERT INTO pp_ad_attribution (openid, click_id, channel, uid) VALUES (?, ?, ?, ?)',
      [openid, clickId, 'TENCENT', uid || null]
    );
    return 1;
  } finally {
    db.close();
  }
}

/** 按 uid 取最新归因的 click_id（下单时快照用） */
async function getClickIdByUid(uid) {
  if (!uid) return null;
  const db = new MySQL();
  try {
    const rows = await db.query(
      'SELECT click_id FROM pp_ad_attribution WHERE uid = ? ORDER BY id DESC LIMIT 1',
      [uid]
    );
    return rows.length ? rows[0].click_id : null;
  } finally {
    db.close();
  }
}

/**
 * 写入回传日志（uk_outer 去重：同一订单号+action_type 只记一条）
 * @returns {number} 1=新插入（需回传），0=已存在（重复订单，跳过）
 */
async function insertConversionLog({ orderSn, actionType, outerActionId, clickId, valueCent }) {
  const db = new MySQL();
  try {
    const res = await db.query(
      `INSERT IGNORE INTO pp_ad_conversion_log
        (order_sn, action_type, outer_action_id, click_id, value_cent, status)
       VALUES (?, ?, ?, ?, ?, 0)`,
      [orderSn, actionType || 'PURCHASE', outerActionId, clickId || null, valueCent ?? null]
    );
    return res.affectedRows;
  } finally {
    db.close();
  }
}

/** 回传成功：更新状态 1 + 应答原文 */
async function markSuccess(id, response) {
  const db = new MySQL();
  try {
    await db.query(
      'UPDATE pp_ad_conversion_log SET status = 1, response = ?, error_msg = NULL WHERE id = ?',
      [String(response || '').slice(0, 2000), id]
    );
  } finally {
    db.close();
  }
}

/** 回传成功（按 outer_action_id）：更新状态 1 + 应答原文 */
async function markSuccessByOuter(outerActionId, response) {
  const db = new MySQL();
  try {
    await db.query(
      'UPDATE pp_ad_conversion_log SET status = 1, response = ?, error_msg = NULL WHERE outer_action_id = ?',
      [String(response || '').slice(0, 2000), outerActionId]
    );
  } finally {
    db.close();
  }
}

/** 回传失败（按 outer_action_id）：更新状态 2 + 原因 + 重试次数 +1 */
async function markFailureByOuter(outerActionId, errorMsg, response) {
  const db = new MySQL();
  try {
    await db.query(
      'UPDATE pp_ad_conversion_log SET status = 2, error_msg = ?, response = ?, retry_count = retry_count + 1 WHERE outer_action_id = ?',
      [String(errorMsg || '').slice(0, 255), String(response || '').slice(0, 2000), outerActionId]
    );
  } finally {
    db.close();
  }
}

/** 回传失败：更新状态 2 + 原因 + 重试次数 +1 */
async function markFailure(id, errorMsg, response) {
  const db = new MySQL();
  try {
    await db.query(
      'UPDATE pp_ad_conversion_log SET status = 2, error_msg = ?, response = ?, retry_count = retry_count + 1 WHERE id = ?',
      [String(errorMsg || '').slice(0, 255), String(response || '').slice(0, 2000), id]
    );
  } finally {
    db.close();
  }
}

/** 取待重试的失败记录（status=2，重试次数 < 30） */
async function listRetryable(limit = 20) {
  const db = new MySQL();
  try {
    return await db.query(
      'SELECT * FROM pp_ad_conversion_log WHERE status = 2 AND retry_count < 30 ORDER BY id ASC LIMIT ?',
      [limit]
    );
  } finally {
    db.close();
  }
}

module.exports = {
  saveAttribution,
  getClickIdByUid,
  insertConversionLog,
  markSuccess,
  markSuccessByOuter,
  markFailure,
  markFailureByOuter,
  listRetryable,
};
