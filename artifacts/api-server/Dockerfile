# Build context: repository root
# docker build -f artifacts/api-server/Dockerfile -t api-server .

FROM node:24-alpine AS builder
WORKDIR /app

RUN npm install -g pnpm@10

# Copy workspace manifests first — Docker caches this layer until deps change
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY artifacts/api-server/package.json ./artifacts/api-server/
COPY lib/db/package.json             ./lib/db/
COPY lib/api-zod/package.json        ./lib/api-zod/
COPY lib/api-spec/package.json       ./lib/api-spec/
COPY lib/api-client-react/package.json ./lib/api-client-react/
COPY scripts/package.json            ./scripts/

RUN pnpm install --frozen-lockfile

# Copy source and build
COPY tsconfig.json tsconfig.base.json ./
COPY artifacts/api-server/           ./artifacts/api-server/
COPY lib/                            ./lib/

RUN pnpm --filter @workspace/api-server run build

# Resolve all workspace symlinks into a flat, real-file node_modules so the
# runner stage gets proper directories (not broken symlinks) for every
# externalized package including @google/genai.
RUN pnpm --filter @workspace/api-server deploy --prod /tmp/api-deploy --legacy

# ── Production image ──────────────────────────────────────────────────────────
FROM node:24-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production

# Copy the esbuild bundle (self-contained except for @google/* externals)
COPY --from=builder /app/artifacts/api-server/dist/ ./dist/

# Copy production node_modules from pnpm deploy — real directories, no symlinks,
# so Node.js can resolve @google/genai and all other externalized packages.
COPY --from=builder /tmp/api-deploy/node_modules/ ./node_modules/

# Cloud Run injects PORT automatically; default matches the EXPOSE below
ENV PORT=8080
EXPOSE 8080

CMD ["node", "--enable-source-maps", "./dist/index.mjs"]
