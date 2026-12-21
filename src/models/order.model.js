/**
 * 订单文件，用来描述一个订单的构成，以及提供订单的基本方法
 */
const format = require('date-fns');
const MySQL = require('../utils/mysql.js');
const car = require('./car.model.js');
const adModel = require('./ad.model.js');
const { formatDateTime } = require('../utils/time.js');

/**
 * 创建订单
 * v1.6.8：下单前校验车辆上架状态，已下架车辆不允许下单
 * v1.6.12：**金额以服务端计价结果为准**，不再采信前端传来的价格
 * @param {*} checkOutData 结算计价信息整个传入
 * @param {object} price pricing.service.calcOrderPrice 的返回（服务端权威计价，v1.7.3 起含优惠券信息）
 * @param {string} [presetOrderSn] 外部指定的订单号（v1.7.3：核销券要先拿到订单号，故由控制器生成后传入）
 * @returns 订单对象；-2=车辆不存在；-3=车辆已下架；undefined=写入失败
 */
async function createOrder(checkOutData, price, presetOrderSn) {
    const db = new MySQL();
    const order_sn = presetOrderSn || genOrderSn(); //获取订单号
    // v1.7.3：新增优惠券 4 列（批次号、券码、抵扣额、实付额）
    // v1.7.23：22 列必须对应 22 个占位符。v1.7.21 加 ad_click_id 时误写成 23 个，
    // mysql2 直接抛 "Expected 23 bindings, saw 22"，被 catch 吞掉后下单必失败——此处改为动态生成，杜绝再错位。
    const insertColumns = ['order_sn', 'uid', 'contact_phone', 'car_id', 'rent_day', 'rent_day_price', 'rent_total_price', 'clean_price', 'server_day_price', 'server_total_price', 'driver_price', 'driver_total_price', 'total_price', 'coupon_id', 'coupon_sn', 'ad_click_id', 'discount_price', 'pay_amount', 'pickup_address', 'return_address', 'pickup_time', 'return_time'];
    const sqlCreateOrder = `INSERT INTO pp_order (${insertColumns.join(',')}) values (${insertColumns.map(() => '?').join(',')})`;
    const orderData = checkOutData.checkOutArray;

    // v1.7.21：腾讯广告归因快照——下单时按 uid 取 click_id 固化到订单，
    // 支付回调据此回传，避免依赖注册/归因时序。查不到（自然流量/未配置）则为 null，不影响下单。
    let adClickId = null;
    try {
      adClickId = await adModel.getClickIdByUid(orderData.uid);
    } catch (e) {
      console.error('[order] 查询广告归因失败（不影响下单）:', e.message);
    }

    // 车辆可用性校验：不存在 / 已下架（status=0）均拒绝下单
    const carInfo = await car.getCarInfo(orderData.data && orderData.data.id);
    if (!carInfo) {
        return -2;
    }
    if (Number(carInfo.status) !== 1) {
        return -3;
    }

    try {
        // 天数与各项金额一律取服务端重算结果；优惠券字段取计价服务产出，无券时为 0/null
        const payAmount = Number(price.pay_amount ?? price.total_price); // 兼容未传 pay_amount 的旧调用
        // v1.7.3：contact_phone 列为 NOT NULL，缺值时兜底为空串，避免整单创建失败
        const res = await db.query(sqlCreateOrder, [order_sn, orderData.uid, orderData.contact_phone || '', orderData.data.id, price.rentDay, price.rent_day_price, price.rent_total_price, price.clean_price, price.server_day_price, price.server_total_price, price.driver_price, price.driver_total_price, price.total_price, price.coupon_id || null, price.coupon_sn || null, adClickId, Number(price.discount_price || 0), payAmount, orderData.pickUpAddress || '', orderData.returnAddress || '', orderData.pickUpTime, orderData.returnTime]);

        if (res.affectedRows > 0) {
            const sqlSelectOrder = 'select * from pp_order where id = ?';
            const result = await db.query(sqlSelectOrder, res.insertId);
            if (result[0]) {
                return result[0];
            }
        }
    } catch (error) {
        console.error(error);
    } finally {
        db.close();
    }
}

/**
 * 生成订单号函数
 * @returns orderSn
 */
function genOrderSn() {
    const moment = require('moment');
    const currentTime = moment().format('YYYYMMDDHHmmss');
    return 'PP' + currentTime;
}

/**
 * 获取订单列表
 * @param {int} pageNumber
 */
// 状态合法值白名单（v1.6.17 筛选用，非法值直接忽略而非报错，保证向后兼容）
const PAY_STATUS_VALUES = [0, 1, 2];           // 0未支付 1已支付 2已退款
const ORDER_STATUS_VALUES = [0, 1, 2, 3, 4];    // 0待取车 1已取车 2已还车 3已完成 4已取消

/**
 * 解析多选状态参数：支持 "0" / "0,1" / "0, 1" / [0,1]
 * 只保留白名单内的整数，非法值忽略；全部非法时返回空数组（= 不加该筛选条件）
 */
function parseStatusFilter(value, allowed) {
    if (value === undefined || value === null || value === '') return [];
    const arr = Array.isArray(value) ? value : String(value).split(',');
    const list = [];
    arr.forEach((v) => {
        const n = Number(String(v).trim());
        if (Number.isInteger(n) && allowed.includes(n) && !list.includes(n)) list.push(n);
    });
    return list;
}

/**
 * 获取订单列表
 * v1.6.17：支持按 支付状态 / 履约状态 筛选（SQL 层筛选，保证是全局筛选而非当前页过滤）
 * @param {int|string} uid 用户ID
 * @param {int|string} pageNumber 页码（从 1 开始）
 * @param {object} [filters] 可选筛选 { pay_status, order_status }，支持逗号分隔多值，非法值忽略
 * @returns {{list: Array, total: number}} | -1（页码为 0）
 */
/**
 * 订单列表：把 DATETIME 列统一格式化为东八区字符串（v1.7.25）
 * 只处理 mysql2 返回 Date 的 DATETIME 字段，毫秒时间戳 pickup_time/return_time 不动。
 */
function decorateOrderTime(row) {
    const r = Object.assign({}, row);
    for (const key of ['create_time', 'update_time', 'pay_time', 'cancel_time']) {
        if (r[key] !== undefined && r[key] !== null && r[key] !== '') {
            r[key] = formatDateTime(r[key]);
        }
    }
    return r;
}

async function getOrderList(uid, pageNumber, filters = {}) {
    //校验页码，不能为0
    if (pageNumber == 0) {
        console.log('页码不能为0');
        return -1;
    }
    const pageSize = 10; // 每页显示的记录数
    const offset = (pageNumber - 1) * pageSize; // 计算偏移量
    const db = new MySQL();

    const payList = parseStatusFilter(filters.pay_status, PAY_STATUS_VALUES);
    const orderList = parseStatusFilter(filters.order_status, ORDER_STATUS_VALUES);

    const where = ['uid = ?'];
    const params = [uid];
    if (payList.length) {
        where.push(`pay_status IN (${payList.map(() => '?').join(',')})`);
        params.push(...payList);
    }
    if (orderList.length) {
        where.push(`order_status IN (${orderList.map(() => '?').join(',')})`);
        params.push(...orderList);
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;

    try {
        const res = await db.query(
            `select * from pp_order ${whereSql} order by create_time desc limit ?,?`,
            [...params, offset, pageSize]
        );
        const [countRow] = await db.query(
            `select COUNT(*) AS total from pp_order ${whereSql}`,
            params
        );
        // v1.7.25：DATETIME 列经 mysql2 序列化成 ISO UTC 串（如 2026-12-21T15:44:03.000Z），
        // 直接吐给小程序会显示成「乱码」且差 8 小时。后端统一格式化为东八区 yyyy-MM-dd HH:mm:ss，
        // 前端只管展示。pickup_time/return_time 是毫秒时间戳字符串，前端已用 formatOrderTime 处理，保持原样。
        const list = (res || []).map((row) => decorateOrderTime(row));
        return { list, total: Number(countRow.total) };
    } catch (error) {
        console.error(error);
    } finally {
        db.close();
    }
}

/**
 * 获取订单详情
 * @param {string} order_sn
 * @returns
 */
async function getOrderDetail(order_sn, uid) {
    const db = new MySQL();
    const sqlGetOrderDetail = 'select * from pp_order where order_sn = ? and uid = ?';
    try {
        let res = await db.query(sqlGetOrderDetail, [order_sn, uid]);
        res = res[0]; //查询结果数据的第一个
        if (res) {
            const carInfo = await car.getCarInfo(res.car_id);
            res['carInfo'] = carInfo;
            //时间转换，前端不用转
            res['create_time'] = format.format(new Date(res['create_time']), 'yyyy-MM-dd HH:mm:ss');
            res['update_time'] = format.format(new Date(res['update_time']), 'yyyy-MM-dd HH:mm:ss');
            res['pickup_time'] = format.format(new Date(parseInt(res['pickup_time'])), 'yyyy-MM-dd HH:mm:ss');
            res['return_time'] = format.format(new Date(parseInt(res['return_time'])), 'yyyy-MM-dd HH:mm:ss');
            // v1.7.3：带上所用优惠券的名称/面额，便于订单详情直接展示（前端无需二次查询）
            res['coupon_name'] = null;
            res['coupon_amount'] = 0;
            if (res.coupon_sn) {
              const couponRows = await db.query(
                'SELECT name, amount FROM pp_user_coupon WHERE coupon_sn = ? LIMIT 1',
                [res.coupon_sn]
              );
              if (couponRows[0]) {
                res['coupon_name'] = couponRows[0].name;
                res['coupon_amount'] = Number(couponRows[0].amount);
              }
            }
            // 实付金额兜底：历史订单 pay_amount 已回填为 total_price
            res['pay_amount'] = Number(res.pay_amount ?? res.total_price);
            return res;
        }
    } catch (error) {
        console.error(error);
        return -1;
    } finally {
        db.close();
    }
}

/**
 * 按订单号查询订单（支付回调核验用）
 * @param {string} order_sn
 */
async function getOrderBySn(order_sn) {
    const db = new MySQL();
    const sqlGetOrder = 'select * from pp_order where order_sn = ?';
    try {
        const res = await db.query(sqlGetOrder, [order_sn]);
        return res[0];
    } catch (error) {
        console.error('[order] getOrderBySn error:', error);
    } finally {
        db.close();
    }
}

/**
 * 标记订单已支付（支付回调落库，幂等）
 * 仅当 pay_status=0 时更新，微信重复通知不会重复写
 * @param {string} order_sn 商户订单号
 * @param {string} transaction_id 微信支付订单号
 * @param {string} timeEnd 微信回调 time_end（YYYYMMDDHHmmss）
 * @returns affectedRows：1=本次落库成功；0=已支付过或订单不存在
 */
async function markOrderPaid(order_sn, transaction_id, timeEnd) {
    const db = new MySQL();
    const payTime = timeEnd
        ? `${timeEnd.slice(0, 4)}-${timeEnd.slice(4, 6)}-${timeEnd.slice(6, 8)} ${timeEnd.slice(8, 10)}:${timeEnd.slice(10, 12)}:${timeEnd.slice(12, 14)}`
        : null;
    const sqlMarkPaid = 'UPDATE pp_order SET pay_status = 1, transaction_id = ?, pay_time = ? WHERE order_sn = ? AND pay_status = 0';
    try {
        const res = await db.query(sqlMarkPaid, [transaction_id, payTime, order_sn]);
        return res.affectedRows;
    } catch (error) {
        console.error('[order] markOrderPaid error:', error);
        return -1;
    } finally {
        db.close();
    }
}

/**
 * 标记订单已退款（退款成功后落库）
 * v1.6.11：pay_status=2（已退款）+ order_status=4（已取消）
 * @param {string} order_sn 商户订单号
 * @returns affectedRows：1=落库成功；0=订单不存在
 */
async function markOrderRefunded(order_sn, cancelFee) {
    const db = new MySQL();
    // v1.7.16：cancelFee 传入时同时落平台服务费与取消时间（admin 全额退款不传，行为不变）
    const hasFee = cancelFee !== undefined;
    const sqlMarkRefunded = hasFee
        ? 'UPDATE pp_order SET pay_status = 2, order_status = 4, cancel_fee = ?, cancel_time = NOW() WHERE order_sn = ?'
        : 'UPDATE pp_order SET pay_status = 2, order_status = 4 WHERE order_sn = ?';
    try {
        const res = await db.query(sqlMarkRefunded, hasFee ? [cancelFee, order_sn] : [order_sn]);
        return res.affectedRows;
    } catch (error) {
        console.error('[order] markOrderRefunded error:', error);
        return -1;
    } finally {
        db.close();
    }
}

/**
 * v1.7.16：扣全额服务费、零退款的取消（不调微信退款，pay_status 保持 1 已支付）
 * 带状态条件防并发二次取消；返回受影响行数（0=状态不符/已被取消）
 */
async function markOrderCancelledNoRefund(order_sn, cancelFee) {
    const db = new MySQL();
    const sql = 'UPDATE pp_order SET order_status = 4, cancel_fee = ?, cancel_time = NOW() WHERE order_sn = ? AND pay_status = 1 AND order_status = 0';
    try {
        const res = await db.query(sql, [cancelFee, order_sn]);
        return res.affectedRows;
    } catch (error) {
        console.error('[order] markOrderCancelledNoRefund error:', error);
        return -1;
    } finally {
        db.close();
    }
}

/**
 * 待支付订单列表（v1.7.8，供定时查单兜底扫描）
 *
 * 只扫「未支付 + 未取消」且创建时间在窗口内的订单：
 *   - `order_status = 0`：排除已取消（4）的废单，那些不用再查；
 *   - 创建时间 **早于 minMinutes**：太新的订单用户可能正在付，查了也是白查；
 *   - 创建时间 **晚于 maxMinutes**：太老的订单微信侧早已关单，没必要反复打扰。
 *
 * @param {object} [opt]
 * @param {number} [opt.minMinutes=3] 最小账龄（分钟）
 * @param {number} [opt.maxMinutes=1440] 最大账龄（分钟，默认 24 小时）
 * @param {number} [opt.limit=50] 每轮最多处理条数
 * @returns {Promise<Array<{order_sn,uid,total_price,pay_amount,create_time}>>}
 */
async function listUnpaidOrders({ minMinutes = 3, maxMinutes = 1440, limit = 50 } = {}) {
    const db = new MySQL();
    const sql = `SELECT order_sn, uid, total_price, pay_amount, create_time
       FROM pp_order
       WHERE pay_status = 0 AND order_status = 0
         AND create_time <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND create_time >= DATE_SUB(NOW(), INTERVAL ? MINUTE)
       ORDER BY create_time DESC
       LIMIT ?`;
    try {
        return await db.query(sql, [Number(minMinutes), Number(maxMinutes), Number(limit)]) || [];
    } catch (error) {
        console.error('[order] listUnpaidOrders error:', error.message);
        return [];
    } finally {
        db.close();
    }
}

/**
 * 取消未支付订单（v1.6.16，C 端自助取消，不涉及资金）
 * 仅把 order_status 置为 4（已取消）；条件里带上 pay_status=0 与 order_status=0，
 * 保证已支付/已取车/已取消的订单不会被误改
 * @param {string} order_sn 订单号
 * @param {number} uid 下单用户（防止越权取消他人订单）
 * @returns affectedRows：1=取消成功；0=订单不存在或状态不满足（已支付/已取车/已取消）
 */
async function cancelUnpaidOrder(order_sn, uid) {
    const db = new MySQL();
    const sqlCancel = 'UPDATE pp_order SET order_status = 4 WHERE order_sn = ? AND uid = ? AND pay_status = 0 AND order_status = 0';
    try {
        const res = await db.query(sqlCancel, [order_sn, uid]);
        return res.affectedRows;
    } catch (error) {
        console.error('[order] cancelUnpaidOrder error:', error);
        return -1;
    } finally {
        db.close();
    }
}

/**
 * v1.7.18：补退服务费后按补退金额冲减 cancel_fee（下限 0），保持 cancel_time 原值
 * 用 GREATEST 防止超额补退把服务费减成负数；affectedRows：1=更新成功，0=订单不存在
 * @param {string} order_sn
 * @param {number} amount 本次补退金额（元）
 */
async function decrementCancelFee(order_sn, amount) {
    const db = new MySQL();
    const sql = 'UPDATE pp_order SET cancel_fee = GREATEST(0, IFNULL(cancel_fee, 0) - ?) WHERE order_sn = ?';
    try {
        const res = await db.query(sql, [Number(amount), order_sn]);
        return res.affectedRows;
    } catch (error) {
        console.error('[order] decrementCancelFee error:', error);
        return -1;
    } finally {
        db.close();
    }
}

module.exports = {
    createOrder,
    genOrderSn,
    getOrderDetail,
    getOrderList,
    getOrderBySn,
    listUnpaidOrders,
    cancelUnpaidOrder,
    markOrderPaid,
    markOrderRefunded,
    markOrderCancelledNoRefund,
    decrementCancelFee,
};
