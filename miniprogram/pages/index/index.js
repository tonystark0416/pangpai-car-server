// index.js
// 首页

// 获取应用实例
const app = getApp();

//引入文件
const util = require('../../utils/util.js');
const locate = require('../../utils/locate.js');
const { request } = require('../../utils/request.js');
const auth = require('../../utils/auth.js');

Page({
  data: {
    canCity:[
      '广州市','佛山市'  //v1.16 业务范围收紧：送车上门/收车上门仅支持广州、佛山，其他城市选点直接拦截
    ],
    openid:'',
    pickup_address:"请选择您的取车地址",
    return_address:"请选择您的还车地址",
    recCarList:[],
    carColLeft:[],  //瀑布流左列（v1.7.20 显式声明，避免首次 setData 前未定义）
    carColRight:[], //瀑布流右列
    // v1.7.22：上拉加载分页状态
    carPage:1,       //当前页码（从 1 开始）
    carLoading:false,//请求防重入
    carNoMore:false, //是否已加载全部
    carTotal:0,      //后端返回的总数（仅用于展示/调试，末页判断以实际返回条数为准）
    // v1.7.20：车型分类 tab。第 1 个「推荐」id 为空=全部车辆，其余来自 /getCarCategories
    categories:[{ id: '', name: '推荐' }],
    currentCatIdx:0,
    currentCatId:'', //当前分类 id，'' 表示推荐（全部）
    begin_time_txt:'选择取车时间',  //传给组件
    end_time_txt:'选择还车时间',  //传给组件
    quche_sourceTime:'',  //传给组件
    huanche_sourceTime:'', //传给组件
    couponList:[],  //v1.7.3 首页可领取的券批次（为空时券区整块隐藏）
    receiving:false //领券防重复提交
  },

  

  //初始化时间
  getNow (type) {
    const date = new Date();
    const nowYear = date.getFullYear();
    const nowMonth = date.getMonth();
    const nowDay = date.getDate();
    const nowHour = util.subTen(date.getHours());
    const nowMinute = util.subTen(date.getMinutes());
    if (type=='quche') {
      let showtime = (nowMonth+1)+"月"+nowDay+"日"+" "+nowHour+":"+nowMinute
      let timeInfo = nowYear+"/"+(nowMonth+1)+"/"+nowDay+" "+nowHour+":"+nowMinute
      app.globalData.pickUpTime = new Date(timeInfo).getTime();
      // console.log(new Date(timeInfo).getTime());
      return showtime
    }else if (type=='huanche') {
      let showtime = (nowMonth+1)+"月"+(nowDay+3)+"日"+" "+nowHour+":"+nowMinute
      let timeInfo = nowYear+"/"+(nowMonth+1)+"/"+(nowDay+3)+" "+nowHour+":"+nowMinute
      app.globalData.returnTime = new Date(timeInfo).getTime();
      // console.log(new Date(timeInfo).getTime());
      return showtime
    }

  },

  bindMultiPickerChange: function(e) {
    console.log('----------------公用日期时间选择器组件传回的值----------------');
    console.log(e);
    console.log(e.detail)
    let timeInfo = e.detail[0]+"/"+e.detail[1]+"/"+e.detail[2]+" "+e.detail[3]+":"+e.detail[4]
    console.log(timeInfo)
    console.log(new Date(timeInfo).getTime())
    if (e.currentTarget.dataset.type=='pickup') {
      app.globalData.pickUpTime = new Date(timeInfo).getTime()
    }else if (e.currentTarget.dataset.type=='return') {
      app.globalData.returnTime = new Date(timeInfo).getTime()
    }
  },

  //设置地址函数
  setAddress:function(res,type,e,add_name){
    console.log(res);
    const address = res.result.formatted_addresses.recommend
    switch (type) {
      case 'auto':
        console.log('it is auto locate');
        //如果定位城市不在业务范围，提示错误

        if (this.data.canCity.includes(res.result.ad_info.city)==false) {
          wx.showToast({
            title: '仅支持广州市、佛山市',
            icon: 'none',
            duration: 2500
          })
          return;
        }else if (this.data.canCity.includes(res.result.ad_info.city)==true) {
          //如果定位城市在业务范围，设置初始地址
          app.globalData.pickUpAddress = address
          app.globalData.returnAddress = address
          this.setData({
            pickup_address:address,
            return_address:address
          })
        }
        break;

      case 'select':
        console.log('it is select locate');
        if (this.data.canCity.includes(res.result.ad_info.city)==false) {
          //城市不在服务范围：提示且不写入地址（取车/还车入口均拦截）
          wx.showToast({
            title: '仅支持广州市、佛山市',
            icon: 'none',
            duration: 2500
          })
          return;
        }
        if(e.currentTarget.dataset.type == 'pickup'){
          app.globalData.pickUpAddress = add_name
          this.setData({
            pickup_address:add_name
          })
        }
        if(e.currentTarget.dataset.type == 'return'){
          app.globalData.returnAddress = add_name
          this.setData({
            return_address:add_name
          })
        }
        break;


      default:
        break;
    }
    

  },

  //手动选择地址
  getUserPoi (e) {
    // 接住点击事件（含 data-type 取车/还车标识），回调完成后转发给 setAddress
    locate.chooseLocate((res, type, add_name) => {
      this.setAddress(res, type, e, add_name)
    })
  },




  //用户点击tab时调用
  titleClick: function (e) {
    this.setData({
      //拿到当前索引并动态改变
      currentIndex: e.currentTarget.dataset.idx,
    })
    
  },


  //v1.7.3 首页派券：可领取的券批次（仅登录用户）
  //无活动批次时 couponList 为空，券区整块隐藏（后台开启活动后自动出现）
  getCouponList () {
    const uid = auth.getUid();
    if (!uid) {
      this.setData({
        couponList: []
      })
      return;
    }
    request({
      url: '/getCouponList',
      data: {
        uid: uid
      }
    }).then((data) => {
      if (!data || data.code !== 200) {
        console.log('[API] 首页可领券列表返回异常：');
        console.log(data);
        this.setData({
          couponList: []
        })
        return;
      }
      //can_receive 已由后端综合「库存 > 0」与「未达限领」，前端直接用它决定按钮能否点
      const list = (data.result || []).map((item) => {
        const canReceive = !!item.can_receive;
        let btnTxt = '领取';
        if (!canReceive) {
          btnTxt = Number(item.remain_stock) > 0 ? '已领取' : '已领完';
        }
        //v1.7.12：valid_type=2（领取后 N 小时可用）不展示批次时间，文案拼「领取后 N 小时内可用」
        const validType = Number(item.valid_type) || 1;
        const useTimeTxt = validType === 2
          ? '领取后 ' + (item.valid_hours || 0) + ' 小时内可用'
          : util.formatDate(item.use_start_time) + ' - ' + util.formatDate(item.use_end_time);
        return Object.assign({}, item, {
          can_receive: canReceive,
          btnTxt: btnTxt,
          useTimeTxt: useTimeTxt
        });
      });
      this.setData({
        couponList: list
      })
    })
  },

  //领取优惠券（v1.7.3 POST /receiveCoupon）
  receiveCoupon (e) {
    const uid = auth.getUid();
    if (!uid) {
      auth.goLogin('/pages/index/index')
      return;
    }
    const index = Number(e.currentTarget.dataset.index);
    const item = this.data.couponList[index];
    if (!item || !item.can_receive) {
      return;
    }
    if (this.data.receiving) {
      return;
    }
    this.setData({
      receiving: true
    })
    wx.showLoading({
      title: '领取中',
      mask: true
    })
    request({
      url: '/receiveCoupon',
      method: 'POST',
      data: {
        uid: uid,
        couponId: item.coupon_id
      }
    }).then((data) => {
      wx.hideLoading();
      this.setData({
        receiving: false
      })
      //成功 {code:200, msg:'领取成功', result:{coupon_sn,...}}
      if (data && data.code === 200) {
        wx.showToast({
          title: data.msg || '领取成功',
          icon: 'success',
          mask: true
        })
        this.getCouponList() //刷新可领状态（库存/限领会变化）
      } else {
        wx.showToast({
          title: (data && data.msg) || '领取失败，请稍后重试',
          icon: 'none',
          duration: 2500
        })
      }
    }).catch(() => {
      wx.hideLoading();
      this.setData({
        receiving: false
      })
    })
  },

  //跳转领券中心 / 我的券包（未登录先引导登录，登录后回到首页券区）
  goCouponPage () {
    if (!auth.isLogin()) {
      auth.ensureLogin('/pages/index/index', '领取优惠券需要先登录，登录后即可领取。')
      return;
    }
    wx.navigateTo({
      url: '/pages/coupon/coupon'
    })
  },

  // v1.7.20：加载分类列表，拼上「推荐」作为第一个 tab
  loadCategories:function () {
    request({
      url: '/getCarCategories'
    }).then((data) => {
      // 成功返回 {code:0, list:[{id,name,sort}]}；失败或非数组时只保留「推荐」
      const list = (data && Array.isArray(data.list)) ? data.list : [];
      const tabs = [{ id: '', name: '推荐' }].concat(list.map((c) => ({ id: c.id, name: c.name })));
      this.setData({ categories: tabs });
    }).catch(() => {
      // 分类加载失败不影响车辆列表：保留默认「推荐」tab
    });
  },

  // v1.7.20：切换分类 tab，重置为第 1 页并重新拉取
  switchCategory:function (e) {
    const { idx, id } = e.currentTarget.dataset;
    const index = Number(idx);
    if (index === this.data.currentCatIdx) {
      return;
    }
    // v1.7.22：切 tab 重置分页状态，避免沿用上一个 tab 的页码/末页标记
    this.setData({
      currentCatIdx: index,
      currentCatId: id || '',
      carPage: 1,
      carNoMore: false,
      carLoading: false
    });
    // 切 tab 时无需等待 openid（车辆列表不依赖登录），直接按分类拉第 1 页
    this.getRecommendCarList(1, id || '', false);
  },

  /**
   * 获取车辆列表（v1.7.22：支持上拉加载）
   * @param {number} pageNum 页码（从 1 开始）
   * @param {string} categoryId 分类 id，空=推荐（全部）
   * @param {boolean} append true=追加下一页（触底），false=替换（首次/切 tab）
   */
  getRecommendCarList:function (pageNum, categoryId, append) {
    // 防重入：追加模式下正在请求则跳过
    if (append && this.data.carLoading) {
      return;
    }
    this.setData({ carLoading: true });
    request({
      url: '/getCarList',
      data:{
        pageNum:pageNum,
        // 推荐 tab 不传 categoryId，后端返回全部上架车辆
        ...(categoryId ? { categoryId: categoryId } : {})
      }
    }).then((data) => {
      //成功返回 {code:0, list:[...], total}；v1.7.22 起带 total
      //价格字段后端可能返回字符串（如 "300"），必须数值化再比较
      const rawList = (data && Array.isArray(data.list)) ? data.list : [];
      const total = (data && typeof data.total === 'number') ? data.total : rawList.length;
      const pageList = rawList.map((item) => {
        const dayPrice = Number(item.day_price) || 0;
        let promoPrice = Number(item.promotion_day_price) || 0;
        if (promoPrice <= 0) {
          promoPrice = dayPrice;
        }
        const savePrice = dayPrice - promoPrice;
        return Object.assign({}, item, {
          payPrice: promoPrice,
          hasDiscount: savePrice > 0,
          savePrice: savePrice
        });
      });
      //追加：基于合并后的全量数组重新按奇偶拆列；否则直接替换
      const all = append ? this.data.recCarList.concat(pageList) : pageList;
      //末页判断：已加载条数 >= 后端总数（total 优先），或本页返回不足 10 条
      const noMore = total > 0 ? all.length >= total : pageList.length < 10;
      this.setData({
        recCarList: all,
        carColLeft: all.filter((item, index) => index % 2 === 0),
        carColRight: all.filter((item, index) => index % 2 === 1),
        carPage: pageNum,
        carTotal: total,
        carNoMore: noMore,
        carLoading: false
      })
    }).catch(() => {
      // 请求失败：复位 loading，允许下次触底重试
      this.setData({ carLoading: false });
    })
  },

  // v1.7.22：触底加载下一页（推荐 tab 与各分类 tab 通用）
  onReachBottom:function () {
    if (this.data.carLoading || this.data.carNoMore) {
      return;
    }
    this.getRecommendCarList(this.data.carPage + 1, this.data.currentCatId, true);
  },

  //首页点击列表item时调用
  clickItem:function(e){
    const carId = e.currentTarget.dataset.car_id;
    //v1.7.5：列表 → 车辆详情（可匿名浏览，接口 uid 选填）→ 详情页「去下单」再强校验登录与地址
    wx.navigateTo({
      url: "/pages/carDetail/carDetail?carId="+carId,
    })
  },



  //加载时调用
  onLoad(option) {
    locate.getLocate(this.setAddress); //获取用户定位,传入设置地址的回调函数
    console.log(decodeURIComponent(option.scene)) 
    app.globalData.source = option.scene;
    //设置初始时间
    this.setData({
      quche_sourceTime:this.getNow('quche'),
      huanche_sourceTime:this.getNow('huanche'),
      date: new Date(Date.parse(new Date())+ 60*60*1000*8).toISOString().substring(0,10), //当前日期
      date2: new Date(Date.parse(new Date())+ 60*60*1000*8).toISOString().substring(0,10) //当前日期
    })

    // v1.7.20：分类 tab 不依赖登录，进入页面即加载
    this.loadCategories();

    if (app.globalData.openid){
      console.log('allreadyset')
      this.getRecommendCarList(1, '', false);

    }else{
      app.checkLoginReadyCallback = (res) => {
        console.log(res)
        this.setData({
          openid:res
        })
        // 避免与已发起的请求重复：仅当还没有任何车辆时才拉（防止 onLoad 与登录回调各拉一次）
        if (!this.data.recCarList.length) {
          this.getRecommendCarList(1, '', false);
        }
      };
    }
  },

  onShow:function(){
    //领券后回到首页刷新可领状态与库存
    this.getCouponList()
  },
  onShareAppMessage(){ 
    wx.showShareMenu({
      withShareTicket:true,
      menu:['shareAppMessage','shareTimeline']
    })
  }

})
