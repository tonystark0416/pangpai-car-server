// pages/orderDetail/orderDetail.js

//引入请求js文件
import wxPay from "../../utils/wxPay.js";
const { request } = require('../../utils/request.js');
const { getOrderStatus } = require('../../utils/orderStatus.js');

// 获取应用实例
const app = getApp();

Page({

  /**
   * 页面的初始数据
   */
  data: {
    orderInfo:{},
    //订单状态展示（由 getOrderStatus 统一映射，页面不再写死枚举）
    statusText:'',
    statusClass:'',
    canPay:false,
    canCancel:false,
    canCancelRefund:false,
    canKefu:false,
    showUnpayTip:false,
    // v1.7.18：退款记录（每笔金额 + 累计退款，多次退款动态累加）
    refundRecords:[],
    refundedTotal:'0.00'
  },

  //取消订单（仅未支付订单，v1.6.16 POST /cancelOrder；B-07：增加二次确认）
  cancelOrder(){
    const orderInfo = this.data.orderInfo;
    if (!orderInfo || !orderInfo.order_sn) {
      return;
    }
    //后端强校验：pay_status=0 且 order_status=0，前端同步拦截
    if (Number(orderInfo.pay_status) !== 0 || Number(orderInfo.order_status) !== 0) {
      wx.showToast({
        title: '当前订单状态不支持取消',
        icon: 'none'
      })
      return;
    }
    wx.showModal({
      title: '取消订单',
      content: '确认取消该未支付订单吗？取消后不可恢复。',
      success: (modalRes) => {
        if (!modalRes.confirm) {
          return;
        }
        wx.showLoading({
          title: '处理中',
          mask: true
        })
        request({
          url: '/cancelOrder',
          method: 'POST',
          data:{
            orderSn: orderInfo.order_sn,
            uid: app.globalData.userid
          }
        }).then((data) => {
          wx.hideLoading();
          console.log(data);
          //成功 {code:200, msg:'订单已取消'}；失败按 res.msg 提示（含引导走退款流程的文案）
          if (data && data.code === 200) {
            wx.showToast({
              title: data.msg || '订单已取消',
              icon: 'success',
              mask: true
            })
            //取消后订单置为已取消（order_status=4），pay_status 保持 0，重新拉取详情
            this.getOrderDetail(orderInfo.order_sn)
          }else{
            wx.showToast({
              title: (data && data.msg) || '取消失败，请稍后重试',
              icon: 'none',
              duration: 2500
            })
          }
        }).catch(() => {
          wx.hideLoading();
        })
      }
    })
  },

  //获取订单详情
  getOrderDetail(orderSn){
    if (!orderSn) {
      return;
    }
    request({
      url: '/getOrderDetail',
      data:{
        orderSn:orderSn,
        uid:app.globalData.userid
      }
    }).then((data) => {
      console.log(data);
      //空数据返回 {code:201, msg:'无订单数据'}
      if (!data || data.code == 201 || !data.result) {
        wx.showToast({
          title: (data && data.msg) || '暂无订单数据',
          icon: 'none'
        })
        this.setData({
          orderInfo:{},
          statusText:'',
          statusClass:'',
          canPay:false,
          canCancel:false,
          canCancelRefund:false,
          canKefu:false,
          showUnpayTip:false,
          refundRecords:[],
          refundedTotal:'0.00'
        })
        return;
      }
      const orderInfo = data.result;
      const status = getOrderStatus(orderInfo);
      this.setData({
        orderInfo:orderInfo,
        //v1.7.3：实付金额（无券订单后端无该字段时回退总价）
        payAmount: (orderInfo.pay_amount !== undefined && orderInfo.pay_amount !== null)
          ? Number(orderInfo.pay_amount)
          : Number(orderInfo.total_price),
        statusText:status.text,
        statusClass:status.class,
        canPay:status.canPay,
        canCancel:status.canCancel,
        canCancelRefund:status.canCancelRefund,
        canKefu:status.canKefu,
        showUnpayTip:status.showUnpayTip
      })
      // v1.7.18：拉取退款记录（每次刷新详情都重新取，补退后累计金额自动跟着变）
      this.loadRefundRecords(orderSn)
    })
  },

  // v1.7.18：加载退款记录——每笔金额 + 累计退款总额
  loadRefundRecords(orderSn){
    request({
      url: '/getOrderPayRecords',
      data:{
        orderSn:orderSn,
        uid:app.globalData.userid
      }
    }).then((data) => {
      if (!data || data.code !== 200 || !data.result) {
        return;
      }
      const refunds = data.result.refunds || [];
      const total = data.result.refunded_total;
      // 金额保留两位小数，避免 124.5 这类展示成一位
      const fmt = (n) => Number(n).toFixed(2);
      this.setData({
        refundRecords: refunds.map((r) => ({
          ...r,
          amount: fmt(r.amount)
        })),
        refundedTotal: fmt(total)
      })
    }).catch(() => {
      // 退款记录是辅助信息，拉取失败不影响详情主流程
    })
  },

  //取消订单（v1.6.11 POST /cancelRefund；v1.7.16 起先调 /getCancelFee 预览服务费再确认）
  cancelRefund(){
    const orderInfo = this.data.orderInfo;
    if (!orderInfo || !orderInfo.order_sn) {
      return;
    }
    //后端强校验：pay_status=1 且 order_status=0，前端同步拦截避免无效请求
    if (Number(orderInfo.pay_status) !== 1 || Number(orderInfo.order_status) !== 0) {
      wx.showToast({
        title: '当前订单状态不支持自助退款',
        icon: 'none'
      })
      return;
    }
    wx.showLoading({ title: '计算取消费', mask: true })
    //v1.7.16：先向后端预览取消费用（规则单一真源在服务端，弹窗看到的与实际扣的一致）
    request({
      url: '/getCancelFee',
      method: 'GET',
      data: {
        orderSn: orderInfo.order_sn,
        uid: app.globalData.userid
      }
    }).then((data) => {
      wx.hideLoading();
      const r = data && data.result;
      if (!data || data.code !== 200 || !r) {
        wx.showToast({
          title: (data && data.msg) || '取消费计算失败，请稍后重试',
          icon: 'none',
          duration: 2500
        })
        return;
      }
      if (r.cancellable === false) {
        wx.showToast({
          title: r.reason || '当前订单状态不支持自助取消',
          icon: 'none',
          duration: 2500
        })
        return;
      }
      wx.showModal({
        title: '取消订单',
        content: r.rule_text + '。确认取消吗？取消后订单不可恢复。',
        success: (modalRes) => {
          if (!modalRes.confirm) {
            return;
          }
          wx.showLoading({
            title: '取消处理中',
            mask: true
          })
          request({
            url: '/cancelRefund',
            method: 'POST',
            data:{
              orderSn: orderInfo.order_sn,
              uid: app.globalData.userid
            }
          }).then((data) => {
            wx.hideLoading();
            console.log(data);
            //成功 {code:200, msg:'取消成功...'}；失败按 res.msg 提示（403/404/400/500）
            if (data && data.code === 200) {
              wx.showToast({
                title: data.msg || '取消成功',
                icon:'none',
                mask:true,
                duration: 3000
              })
              //取消后订单变为 已取消(order_status=4)，以服务端为准重新拉取
              this.getOrderDetail(orderInfo.order_sn)
            }else{
              wx.showToast({
                title: (data && data.msg) || '取消失败，请稍后重试',
                icon:'none',
                duration: 2500
              })
            }
        }).catch(() => {
          wx.hideLoading();
        })
      }
    })
    })
  },

  // 发起支付
  goPay:function(){
    console.log('going to second pay...');
    let orderSn = this.data.orderInfo.order_sn;
    console.log(orderSn);
    // v1.7.3：支付金额用实付 pay_amount（无券时等于 total_price），服务端会校验金额
    // totalFee 单位：分（与支付回调 total_fee === 实付×100 的核验口径一致）
    const payAmount = (this.data.orderInfo.pay_amount !== undefined && this.data.orderInfo.pay_amount !== null)
      ? Number(this.data.orderInfo.pay_amount)
      : Number(this.data.orderInfo.total_price);
    let totalFee = payAmount * 100;
    console.log(totalFee);
    wxPay.wxPayment(app.globalData.openid,'庞派租车服务',totalFee,orderSn,this.checkPay)
  },

  //检查支付是否成功（wxPay.js支付函数的回调）
  checkPay:function (res) {
    let that = this;
    const orderSn = this.data.orderInfo.order_sn;
    if(res.errMsg=="requestPayment:ok"){ //如果支付成功
      //改为查询后端支付结果，替代原来固定等待 2 秒的盲等
      wx.showLoading({
        title: '确认支付结果中',
        mask: true
      })
      request({
        url: '/queryWxPayOrder',
        data:{
          outTradeNo: orderSn
        }
      }).then((payRes) => {
        wx.hideLoading();
        const paid = payRes && payRes.success && payRes.data && payRes.data.trade_state === 'SUCCESS';
        wx.showToast({
          title: paid ? '支付成功' : '支付结果确认中',
          icon: 'none'
        })
        that.getOrderDetail(orderSn)
      }).catch(() => {
        wx.hideLoading();
        that.getOrderDetail(orderSn)
      })
    }else{
      wx.showToast({
        title: '支付失败，请重新支付',
        icon:'none'
      })
      that.getOrderDetail(orderSn)
    }
  },

  //复制订单号：方便用户找客服时报单号（wx.setClipboardData 成功后系统自动提示「内容已复制」，不再手动 toast）
  copyOrderSn() {
    const orderSn = String(this.data.orderInfo.order_sn || '');
    if (!orderSn) {
      return;
    }
    wx.setClipboardData({
      data: orderSn
    })
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad(options) {
    console.log(options.orderSn)
    this.getOrderDetail(options.orderSn)
  },
})
