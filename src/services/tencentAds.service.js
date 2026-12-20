/**
 * 腾讯广告 OCPX 转化回传服务（v1.7.21）
 *
 * 采用「方式二」：固定 API + URL Query 鉴权
 *   POST https://api.e.qq.com/v3.0/user_actions/add
 *     ?access_token=xxx&timestamp=xxx&nonce=xxx
 *   body: { account_id, user_action_set_id, actions:[{...}] }
 *
 * 鉴权参数：access_token（下划线）、timestamp（秒级 GMT+8，误差≤300s）、nonce（≤32 字符全局唯一）
 * 关键口径：channel=TENCENT（切勿 NATURAL）、金额 value 单位分、outer_action_id 去重、30000 错误 1 分钟后重试
 *
 * access_token 由 oauth/token（client_credentials 模式）获取，缓存到文件，定时任务刷新。
 * 未配置 ADS_CLIENT_ID 时整条链路静默跳过（未投放时不影响业务）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const config = require('../config');
const adModel = require('../models/ad.model');

const cfg = config.tencentAds;

/** 内存缓存：避免每次上报都读文件 */
let tokenCache = null;

/** 生成 nonce（≤32 字符，全局唯一） */
function genNonce() {
  return crypto.randomBytes(16).toString('hex'); // 32 字符
}

/**
 * 获取 access_token（优先内存 → 文件缓存 → 调 oauth/token）
 * 缓存文件格式：{ access_token, expires_at(毫秒) }
 */
async function getAccessToken() {
  if (!cfg.enabled) return null;
  const now = Date.now();
  if (tokenCache && tokenCache.access_token && tokenCache.expires_at - 60000 > now) {
    return tokenCache.access_token;
  }
  // 读文件缓存
  try {
    if (fs.existsSync(cfg.tokenFile)) {
      const cached = JSON.parse(fs.readFileSync(cfg.tokenFile, 'utf8'));
      if (cached.access_token && cached.expires_at - 60000 > now) {
        tokenCache = cached;
        return cached.access_token;
      }
    }
  } catch (e) {
    console.error('[ads] 读取 token 缓存失败:', e.message);
  }
  // 重新获取
  return await refreshAccessToken();
}

/** 调 oauth/token 刷新 access_token 并写缓存（client_credentials 模式） */
async function refreshAccessToken() {
  if (!cfg.enabled) return null;
  try {
    const { data } = await axios.get(cfg.tokenUrl, {
      params: {
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        grant_type: 'CLIENT_CREDENTIALS',
      },
      timeout: 10000,
    });
    // 成功：{ code:0, data:{ access_token, expires_in } } 或直接 { access_token, expires_in }
    const payload = data && data.data ? data.data : data;
    const token = payload && payload.access_token;
    if (!token) {
      console.error('[ads] oauth/token 未返回 access_token:', JSON.stringify(data));
      return null;
    }
    const expiresIn = Number(payload.expires_in || 86400); // 默认 24h
    const cached = {
      access_token: token,
      expires_at: Date.now() + expiresIn * 1000,
    };
    tokenCache = cached;
    fs.mkdirSync(path.dirname(cfg.tokenFile), { recursive: true });
    fs.writeFileSync(cfg.tokenFile, JSON.stringify(cached), 'utf8');
    console.log('[ads] access_token 已刷新，有效期', expiresIn, '秒');
    return token;
  } catch (e) {
    console.error('[ads] 刷新 access_token 失败:', e.message);
    return null;
  }
}

/**
 * 上报一次转化（底层单次请求）
 * @returns {Promise<{ok:boolean, retryable:boolean, raw:object}>}
 */
async function reportOnce({ actionType, outerActionId, actionTime, clickId, openid, valueCent }) {
  const token = await getAccessToken();
  if (!token) {
    return { ok: false, retryable: true, raw: { error: 'no access_token' } };
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const action = {
    action_type: actionType || 'PURCHASE',
    outer_action_id: outerActionId,
    action_time: actionTime || timestamp,
    // 金额（实付×100，单位分）——仅 ROI 优化需要，传了必须为正整数
    ...(valueCent !== undefined && valueCent !== null ? { action_param: { value: valueCent } } : {}),
    channel: 'TENCENT', // 切勿填 NATURAL
  };
  // 归因二选一：优先 click_id（点击归因），无则回退 openid（user_id 方式）
  if (clickId) {
    action.trace = { click_id: clickId };
  } else if (openid) {
    action.user_id = { wechat_app_id: cfg.wechatAppId, wechat_openid: openid };
  } else {
    return { ok: false, retryable: false, raw: { error: 'no click_id and no openid' } };
  }

  try {
    const { data } = await axios.post(
      cfg.reportUrl,
      {
        account_id: Number(cfg.accountId),
        user_action_set_id: Number(cfg.userActionSetId),
        actions: [action],
      },
      {
        params: {
          access_token: token,
          timestamp,
          nonce: genNonce(),
        },
        timeout: 10000,
      }
    );
    const code = data && data.code;
    // code=0 仅代表接收成功；30000 API_ERROR 建议 1 分钟后重试
    const ok = Number(code) === 0;
    return { ok, retryable: !ok && Number(code) === 30000, raw: data };
  } catch (e) {
    const resp = e.response && e.response.data;
    const code = resp && resp.code;
    return {
      ok: false,
      retryable: Number(code) === 30000 || !e.response, // 网络错误也重试
      raw: resp || { error: e.message },
    };
  }
}

/**
 * 上报付费转化（对外主入口，异步安全）
 * 流程：日志去重落库 → 调用 API → 成功标记 1 / 失败标记 2（留待重试）
 * 本函数不抛异常，失败只记录日志，绝不阻塞支付回调应答。
 */
async function reportPurchase({ orderSn, clickId, openid, payAmount, actionTime }) {
  if (!cfg.enabled) return { skipped: true };
  // 金额：实付 ×100，正整数；兜底 total 由调用方已处理
  const valueCent = Math.round(Number(payAmount || 0) * 100);
  const outerActionId = orderSn; // 订单号天然幂等
  const inserted = await adModel.insertConversionLog({
    orderSn,
    actionType: 'PURCHASE',
    outerActionId,
    clickId,
    valueCent,
  });
  if (!inserted) {
    // 已存在（重复订单/已回传）
    return { skipped: true, reason: 'duplicate' };
  }
  const res = await reportOnce({
    actionType: 'PURCHASE',
    outerActionId,
    actionTime,
    clickId,
    openid,
    valueCent,
  });
  // 取回日志 id 以更新状态
  if (res.ok) {
    await adModel.markSuccessByOuter(outerActionId, JSON.stringify(res.raw));
  } else {
    await adModel.markFailureByOuter(outerActionId, res.raw && (res.raw.message || res.raw.error || '上报失败'), JSON.stringify(res.raw));
  }
  return res;
}

/** 重试所有失败记录（由定时任务调用） */
async function retryFailed() {
  if (!cfg.enabled) return;
  const rows = await adModel.listRetryable(20);
  for (const row of rows) {
    const res = await reportOnce({
      actionType: row.action_type,
      outerActionId: row.outer_action_id,
      actionTime: row.action_time || undefined,
      clickId: row.click_id,
      valueCent: row.value_cent,
    });
    if (res.ok) {
      await adModel.markSuccess(row.id, JSON.stringify(res.raw));
    } else if (!res.retryable) {
      // 不可重试的永久错误，标记失败原因（保留状态2但不再重试由 retry_count 控制）
      await adModel.markFailure(row.id, res.raw && (res.raw.message || res.raw.error || '上报失败'), JSON.stringify(res.raw));
    } else {
      await adModel.markFailure(row.id, res.raw && (res.raw.message || res.raw.error || '上报失败'), JSON.stringify(res.raw));
    }
  }
}

module.exports = {
  getAccessToken,
  refreshAccessToken,
  reportPurchase,
  retryFailed,
  reportOnce, // 暴露便于自测
};
