/**
 * v1.7.18 幂等迁移：历史退款流水 out_trade_no 置 NULL，释放 uk_pay 唯一键
 *
 * 背景：旧代码给退款流水写了 out_trade_no=订单号，命中唯一键 uk_pay(record_type,out_trade_no)，
 * 同一订单的第二笔退款会被覆盖。v1.7.18 起退款流水不再写 out_trade_no（幂等交给 uk_refund_no），
 * 本脚本把存量退款流水统一迁移到新口径，避免老订单再次补退时被覆盖。
 *
 * 说明：order_sn 字段仍保留订单号，不影响按订单查流水/后台展示；仅 out_trade_no 置空。
 * 运行：node scripts/migrate_refund_dedup.js [--apply]（默认 dry-run）
 */
const MySQL = require('../src/utils/mysql');

const APPLY = process.argv.includes('--apply');

async function main() {
  const db = new MySQL();
  try {
    const before = await db.query(
      'SELECT COUNT(*) AS c FROM pp_pay_record WHERE record_type = 2 AND out_trade_no IS NOT NULL'
    );
    const n = Number(before[0].c);
    console.log(`退款流水中 out_trade_no 非空的行：${n} 条`);
    if (!n) {
      console.log('· 无需迁移\n');
      return;
    }
    if (!APPLY) {
      console.log('[dry-run] 未写库。确认后加 --apply。\n');
      return;
    }
    const res = await db.query(
      'UPDATE pp_pay_record SET out_trade_no = NULL WHERE record_type = 2 AND out_trade_no IS NOT NULL'
    );
    console.log(`✓ 已迁移 ${res.affectedRows} 条（out_trade_no → NULL）\n`);
  } finally {
    db.close();
  }
}

main().catch((e) => { console.error('迁移失败:', e.message); process.exit(1); });
