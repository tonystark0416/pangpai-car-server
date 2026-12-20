/**
 * 车辆数据访问层
 */
const MySQL = require('../utils/mysql.js');

/**
 * 分页获取汽车列表（小程序端）
 * v1.6.7：仅输出上架车辆（status=1），按 sort 升序排序（sort 相同则新发布的在前）
 * @param {int} pageNumber
 * @returns
 */
async function getCarList(pageNumber, categoryId) {
    if (pageNumber == 0) {
        console.log('页码不能为0');
        return { list: [], total: 0 };
    }
    const db = new MySQL();
    const pageSize = 10; // 每页显示的记录数
    const offset = (pageNumber - 1) * pageSize; // 计算偏移量
    // v1.7.20：可选按分类筛选；categoryId 为空时返回全部（推荐 tab）
    const hasCategory = categoryId !== undefined && categoryId !== null && categoryId !== '' && categoryId !== 0 && categoryId !== '0';
    const where = hasCategory ? 'status = 1 and category_id = ?' : 'status = 1';
    const params = hasCategory ? [Number(categoryId), offset, pageSize] : [offset, pageSize];
    const sql_getCarList = `select * from pp_car where ${where} order by sort asc, id desc limit ?,?`;
    // v1.7.22：count 与列表用同一套 where（含 categoryId），供小程序判断末页
    const sqlCount = `select count(*) as total from pp_car where ${where}`;
    try {
        const result = await db.query(sql_getCarList, params);
        // count 用去掉 limit 后的参数（offset/pageSize 不参与）
        const countParams = hasCategory ? [Number(categoryId)] : [];
        const [{ total }] = await db.query(sqlCount, countParams);
        return { list: result, total };
    } catch (error) {
        console.error(error);
        return { list: [], total: 0 };
    } finally {
        db.close();
    }
}

/**
 * 获取上架分类列表（小程序首页 tab）
 * @returns 分类数组 [{id, name, sort}]
 */
async function getCategoryList() {
    const db = new MySQL();
    try {
        return await db.query('select id, name, sort from pp_car_category where status = 1 order by sort asc, id asc');
    } catch (error) {
        console.error(error);
        return [];
    } finally {
        db.close();
    }
}

/**
 * 获取单个汽车信息
 * @param {*} carId
 * @returns
 */
async function getCarInfo(carId) {
    if (!carId) {
        return -1;
    }
    const db = new MySQL();
    const sql_getCarInfo = "select * from pp_car where id = ?";
    try {
        const result = await db.query(sql_getCarInfo, carId);
        return result[0];
    } catch (error) {
        console.error(error);
    } finally {
        db.close();
    }
}

module.exports = {
    getCarList,
    getCarInfo,
    getCategoryList,
};
