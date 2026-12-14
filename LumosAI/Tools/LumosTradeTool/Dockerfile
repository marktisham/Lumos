# Build + runtime container for LumosTradeTool (Node.js MCP server)

# Base image pinned by digest (multi-arch index). To update: docker buildx imagetools inspect <image:tag>
FROM node:22.24.0-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS build

WORKDIR /app

# Copy just enough for dependency installation first (better caching)
COPY LumosAI/Tools/LumosTradeTool/package.json ./LumosAI/Tools/LumosTradeTool/package.json
COPY LumosAI/Tools/LumosTradeTool/package-lock.json ./LumosAI/Tools/LumosTradeTool/package-lock.json
COPY LumosAI/Tools/LumosTradeTool/tsconfig.json ./LumosAI/Tools/LumosTradeTool/tsconfig.json

# Local dependency: LumosTrade (build it so dist/ exists)
COPY LumosTrade/package.json ./LumosTrade/package.json
COPY LumosTrade/package-lock.json ./LumosTrade/package-lock.json
COPY LumosTrade/tsconfig.json ./LumosTrade/tsconfig.json
COPY LumosTrade/src ./LumosTrade/src
COPY LumosTrade/config ./LumosTrade/config

WORKDIR /app/LumosTrade
RUN npm ci --no-audit --no-fund
RUN npx tsc -p tsconfig.json \
	&& mkdir -p dist/config config \
	&& cp -R config/* dist/config/ || true \
	&& cp -R config/* config/ || true

WORKDIR /app/LumosAI/Tools/LumosTradeTool
RUN npm ci --no-audit --no-fund

# Copy sources and build
COPY LumosAI/Tools/LumosTradeTool/src ./src
RUN npm run build


FROM node:22.24.0-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS runtime

ARG NODE_ENV=production
ENV NODE_ENV=${NODE_ENV}
WORKDIR /app/LumosAI/Tools/LumosTradeTool

# Bring runtime deps + built output
COPY --from=build /app/LumosAI/Tools/LumosTradeTool/package.json ./package.json
COPY --from=build /app/LumosAI/Tools/LumosTradeTool/node_modules ./node_modules
COPY --from=build /app/LumosAI/Tools/LumosTradeTool/dist ./dist
COPY --from=build /app/LumosTrade /app/LumosTrade

EXPOSE 8080
# Run as the unprivileged user that the node image provides, not root
USER node

CMD ["node", "dist/index.js"]
