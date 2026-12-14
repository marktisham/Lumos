# Use official Node.js LTS image
FROM node:22-slim

# Create app directory
WORKDIR /app

# NOTE: this Dockerfile expects TypeScript to be built in each package
# (i.e. `dist/` directories present). The _deploy.sh builds packages
# before invoking Cloud Build. We copy only package manifests and compiled
# `dist/` output to keep the image small.

# Define root directory for clarity (paths relative to build context root)
ARG ROOT_DIR=.
ARG LUMOSAPP_DIR=${ROOT_DIR}/LumosApp
ARG LUMOSTRADE_DIR=${ROOT_DIR}/LumosTrade

# Copy package manifests and lockfiles so npm installs exactly the versions we
# built and tested with (including the local file dependency to ../LumosTrade).
# Without the lockfiles, npm resolves semver ranges to whatever is newest at build
# time, which once pulled in a mysql2 release that broke database logins.
COPY ${LUMOSAPP_DIR}/package.json ${LUMOSAPP_DIR}/package-lock.json ./LumosApp/
COPY ${LUMOSTRADE_DIR}/package.json ${LUMOSTRADE_DIR}/package-lock.json ./LumosTrade/

# Copy only compiled output
COPY ${LUMOSAPP_DIR}/dist ./LumosApp/dist
COPY ${LUMOSTRADE_DIR}/dist ./LumosTrade/dist

# Copy config files for LumosTrade only (LumosApp no longer uses config files)
COPY ${LUMOSTRADE_DIR}/config ./LumosTrade/config

# Install production dependencies for LumosTrade
WORKDIR /app/LumosTrade
RUN npm ci --omit=dev --no-audit --no-fund

# Install production dependencies for LumosApp. npm will resolve the local
# dependency to ../LumosTrade because that folder exists in the image.
WORKDIR /app/LumosApp
RUN npm ci --omit=dev --no-audit --no-fund

# Expose the port Cloud Run expects by default
ENV PORT=8080
EXPOSE 8080

# Run as the unprivileged user that the node image provides, not root
USER node

# Start the compiled application
CMD ["node", "dist/index.js"]
