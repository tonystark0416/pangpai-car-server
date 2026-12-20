/**
 * 腾讯广告 access_token 定时刷新 + 失败回传重试（v1.7.21）
 * 启动方式：PM2 应用 pangpai-ads（见 ecosystem.config.cjs）
 * - 启动即刷一次 + 每 20 小时刷新（token 默认 24h，留足余量）
 * - 每 1 分钟重试一次失败回传（status=2，30000 错误按官方建议 1 分钟间隔）
 */
const schedule = require('node-schedule');
const ads = require('../services/tencentAds.service');

function refresh() {
  ads.refreshAccessToken().catch((e) => {
    console.error('[ads-task] token 刷新异常:', e.message);
  });
}

function retry() {
  ads.retryFailed().catch((e) => {
    console.error('[ads-task] 失败重试异常:', e.message);
  });
}

// 启动即刷一次
refresh();

// 每 20 小时刷新 token（cron: 秒 分 时 日 月 周）
schedule.scheduleJob('0 0 20 * * ?', () => {
  console.log('[ads-task] 定时刷新 token', new Date());
  refresh();
});

// 未配置时 retryFailed 内部会静默跳过，无需额外判断
schedule.scheduleJob('0 * * * * ?', () => {
  retry();
});
