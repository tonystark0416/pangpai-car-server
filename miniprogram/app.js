// app.js

const { request } = require("utils/request.js");

App({
  globalData: {
    userInfo: null,
    userid: null,
    openid: null,
    pickUpTime:'',
    returnTime:'',
    pickUpAddress:'',
    returnAddress:'',
    source:'', //分享/渠道来源（B-14：补充声明）
    adClickId:'' //腾讯广告点击ID（v1.7.21）
  },

  onLaunch(options) {
    let that = this;
    // v1.7.21：腾讯广告点击归因——从启动参数提取 click_id 并持久化
    // 微信流量参数名为 gdt_vid，其他流量（优量汇等）为 qz_gdt；两者都没有则为自然流量
    const q = (options && options.query) || {};
    const clickId = q.gdt_vid || q.qz_gdt || '';
    that.globalData.adClickId = clickId;
    if (clickId) {
      wx.setStorageSync('ad_click_id', clickId);
      console.log('腾讯广告点击ID：' + clickId);
    } else {
      // 非广告启动：沿用上次缓存的归因（用户可能先点广告、后从会话再次进入）
      that.globalData.adClickId = wx.getStorageSync('ad_click_id') || '';
    }
    //先回填本地缓存的 uid / openid，避免页面 onShow 早于登录请求完成时误判为未登录
    const cachedUid = wx.getStorageSync('uid');
    if (cachedUid) {
      that.globalData.userid = cachedUid;
    }
    const cachedOpenid = wx.getStorageSync('openid');
    if (cachedOpenid) {
      that.globalData.openid = cachedOpenid;
      that.globalData.unionid = wx.getStorageSync('unionid') || '';
    }
    // 小程序登录：code 换 openid → tryLogin 静默登录
    wx.login({
      success: function(res) {
        console.log('这是登陆code：'+res.code)
        request({
          url: '/getOpenid?code=' + res.code
        }).then(function(data) {
          //失败返回 {code:201, msg:'缺少code参数'}；code 失效时 result 中为微信错误码（如 40029）
          const result = (data && data.result) || {};
          const openid = result.openid;
          if (!openid) {
            console.log('获取 openid 失败', data);
            return null; //中断后续 tryLogin
          }
          console.log('这是openid：'+openid)
          wx.setStorageSync('openid', openid); //保存openid到本地
          wx.setStorageSync('unionid', result.unionid || '');
          that.globalData.openid = openid;  //设置全局变量openid，用于后续页面应用
          that.globalData.unionid = result.unionid || '';
          // v1.7.21：拿到 openid 后上报广告归因（新老用户都覆盖；clickId 为空时后端静默成功）
          if (that.globalData.adClickId) {
            request({
              url: '/reportAdClick',
              method: 'POST',
              data: {
                openid: openid,
                clickId: that.globalData.adClickId,
                uid: that.globalData.userid || ''
              }
            }).catch(function(err) {
              console.log('广告归因上报失败（不影响主流程）', err);
            });
          }
          if (that.checkLoginReadyCallback) {
            that.checkLoginReadyCallback(openid);
          }
          //拿到openid后，请求trylogin接口（unionid 可选，有则传，便于跨小程序识别同一用户）
          return request({
            url: '/tryLogin',
            data: {
              openid: openid,
              unionid: result.unionid || ''
            }
          });
        }).then(function(data) {
          if (!data) {
            return;
          }
          if (data && data.result && data.result.id) {
            that.globalData.userid = data.result.id; //设置全局变量userid，用于后续页面应用
            wx.setStorageSync('uid', data.result.id);  //保存userid到本地
          } else if (data && (data.code === 202 || data.needRegister)) {
            //v1.7.0：该微信尚未注册账号（不再自动建号），保持未登录态，由业务入口引导注册
            console.log('该微信尚未注册，需引导手机号注册', data.msg);
            if (that.onNeedRegister) {
              that.onNeedRegister();
            }
          } else {
            console.log('tryLogin失败', data && data.msg);
          }
        }).catch(function(err) {
          console.log('登录流程请求失败', err);
        });
      }
    })
  }

})
