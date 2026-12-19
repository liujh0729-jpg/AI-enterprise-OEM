/**
 * 一次性导出：把遗留表 workbuddy_host_model_grants 的全部行写成 JSON 备份。
 *
 * 背景：bot-host 的平台模型授权机制已下线，该表生产代码已无引用，准备单独出迁移删除；
 * 删表前先留一份可审计的冷备份。脚本只用原始 SQL 读表，不依赖 Prisma Client 里的模型，
 * 因此在 schema 删除该 model、重新生成 client 之后仍可执行。
 *
 * 用法：pnpm --filter aiworkin-enterprise-api exec tsx scripts/export-workbuddy-host-model-grants.ts [输出路径]
 * 默认输出：backend/prisma/backups/workbuddy_host_model_grants-<YYYYMMDD-HHmmss>.json
 * 控制台只打印行数与文件路径，不打印字段值。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
config({
  path: fileURLToPath(new URL('../.env', import.meta.url)),
});
import { PrismaClient } from '../generated/prisma';

const TABLE = 'workbuddy_host_model_grants';

function timestamp(now = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('缺少 DATABASE_URL（backend/.env 或进程环境）');
  }
  const outFile = resolve(
    process.argv[2] ||
      `prisma/backups/${TABLE}-${timestamp()}.json`,
  );
  mkdirSync(dirname(outFile), { recursive: true });

  const prisma = new PrismaClient();
  try {
    // 表名是小写 snake_case，不带引号在 MySQL / PostgreSQL 上都能命中同一张表。
    const rows = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
      `SELECT * FROM ${TABLE} ORDER BY id ASC`,
    );
    const payload = {
      table: TABLE,
      exportedAt: new Date().toISOString(),
      rowCount: rows.length,
      rows,
    };
    writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(`导出完成：${rows.length} 行`);
    console.log(`文件：${outFile}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
