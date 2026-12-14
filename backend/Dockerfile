# 后端（Hono + Prisma）演示镜像：安装依赖 → 生成 Prisma Client → tsx 启动
# 生产请改用 `pnpm build` 产物 + 独立迁移流程。
FROM node:24-slim AS base
ENV NODE_ENV=development
WORKDIR /app
RUN corepack enable
# 依赖清单（利用层缓存）
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY backend/package.json ./backend/
COPY backend/prisma ./backend/prisma
COPY packages/contracts/package.json ./packages/contracts/
# finance-core 与 backend 一样在 workspace 内，其 prepare 会在 install 阶段跑 tsc，
# 所以 tsconfig 与 src 必须同层就位，否则 pnpm install 直接失败。
COPY packages/finance-core/package.json packages/finance-core/tsconfig.json ./packages/finance-core/
COPY packages/finance-core/src ./packages/finance-core/src
# 后端 postinstall 需要 scripts/prisma-generate-auto.mjs；prisma schema 与占位连接串先就位，
# 客户端在容器启动时按真实 DB_PROVIDER / DATABASE_URL 重新生成。
COPY scripts ./scripts
RUN printf 'DATABASE_URL=mysql://build:build@127.0.0.1:3306/build\n' > backend/.env \
  && pnpm install --no-frozen-lockfile \
  && rm -f backend/.env
# 源码
COPY packages ./packages
COPY backend ./backend
# 构建共享包（前端/后端运行时按包名解析到各自 dist：tsx 启动必须能找到）
RUN pnpm --filter @enterprise/finance-core build \
  && pnpm --filter @enterprise/contracts build
EXPOSE 1690
CMD ["pnpm", "--filter", "aiworkin-enterprise-api", "start"]
