// utils/subscribe.js 微信订阅消息（一次性）
// 模板 id 列表与触发时机（2026-11-08 第 3 个模板更换）:
// 1) 车辆详情页点「去下单」时触发（carDetail.js goOrder）
// 注意：requestSubscribeMessage 必须由用户点击行为直接触发，不能在 onLoad/异步回调里调用
const TEMPLATE_IDS = [
  'BvUFG-oTw7CS_XO53S__WNamnNdqbewkNjoXQbN6efE',
  'XgYCbDclCSdPVtTDEcmkSvEz057RgjLtv6gWaxJkhjQ',
  'WHJ4lv4DwJn6R9NQAJLh6dhuXX4uz0A37fC7-zzmeH8'
];

/**
 * 请求订阅消息，无论用户同意/拒绝/出错都继续执行 callback（继续下单流程）
 * 微信规则：不得强制订阅才能使用功能，用户拒绝后要能正常走业务，所以跳转放在 complete 里
 * @param {Function} [callback] 订阅弹窗关闭后（含拒绝/失败）继续执行的下单跳转
 */
function requestOrderSubscribe(callback) {
  //基础库过低无此 API 时直接放行，不阻塞下单
  if (!wx.requestSubscribeMessage) {
    if (callback) { callback(); }
    return;
  }
  wx.requestSubscribeMessage({
    tmplIds: TEMPLATE_IDS,
    complete() {
      if (callback) { callback(); }
    }
  })
}

module.exports = { requestOrderSubscribe, TEMPLATE_IDS };
