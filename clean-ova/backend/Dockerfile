# Clean Ova API. Built and run by Render (see render.yaml at the repo root).
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY scripts/migrate.mjs scripts/delete-account.mjs ./scripts/
COPY database ./database
RUN mkdir -p uploads && chown -R node:node /app
USER node
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:${PORT:-5000}/health >/dev/null || exit 1
# Apply any new database migrations, then start the API.
CMD ["sh", "-c", "node scripts/migrate.mjs && node src/server.js"]
