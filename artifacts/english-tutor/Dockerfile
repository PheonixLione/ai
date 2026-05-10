# Build context: repository root
# docker build -f artifacts/english-tutor/Dockerfile --build-arg VITE_API_URL=https://... -t english-tutor .

FROM node:24-alpine AS builder
WORKDIR /app

RUN npm install -g pnpm@10

# Copy workspace manifests first — Docker caches this layer until deps change
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY artifacts/english-tutor/package.json ./artifacts/english-tutor/
COPY lib/db/package.json             ./lib/db/
COPY lib/api-zod/package.json        ./lib/api-zod/
COPY lib/api-spec/package.json       ./lib/api-spec/
COPY lib/api-client-react/package.json ./lib/api-client-react/
COPY scripts/package.json            ./scripts/

RUN pnpm install --frozen-lockfile

# VITE_API_URL is baked into the JS bundle at build time
ARG VITE_API_URL
ENV VITE_API_URL=$VITE_API_URL

ARG VITE_GOOGLE_CLIENT_ID
ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID

# Build identifier baked into the JS bundle and also written to /version.txt at
# the doc root. Client polls /version.txt and compares; if the server's value
# differs from the value baked into the loaded JS, a banner prompts the user
# to refresh. Cloud Build passes its $BUILD_ID here, which is unique per build.
ARG VITE_BUILD_ID
ENV VITE_BUILD_ID=$VITE_BUILD_ID

# Copy source and build
COPY tsconfig.json tsconfig.base.json ./
COPY artifacts/english-tutor/         ./artifacts/english-tutor/
COPY lib/                             ./lib/

RUN pnpm --filter @workspace/english-tutor run build && \
    printf '%s' "${VITE_BUILD_ID:-dev}" > /app/artifacts/english-tutor/dist/public/version.txt && \
    node /app/artifacts/english-tutor/scripts/build-blog.mjs

# ── Production image — nginx serving static files ─────────────────────────────
FROM nginx:1.27-alpine AS runner

COPY --from=builder /app/artifacts/english-tutor/dist/public/ /usr/share/nginx/html/
COPY artifacts/english-tutor/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080
CMD ["/bin/sh", "-c", "envsubst '$PORT' < /etc/nginx/conf.d/default.conf > /tmp/default.conf && cp /tmp/default.conf /etc/nginx/conf.d/default.conf && nginx -g 'daemon off;'"]
