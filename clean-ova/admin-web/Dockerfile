# Owner dashboard: built with Vite, served by Caddy (see deploy/docker-compose.yml and deploy/Caddyfile).
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Public values baked into the page at build time (passed by docker-compose from deploy/.env).
ARG VITE_API_URL
ARG VITE_FIREBASE_API_KEY
ARG VITE_FIREBASE_AUTH_DOMAIN
ARG VITE_FIREBASE_PROJECT_ID
ARG VITE_FIREBASE_APP_ID
ARG VITE_FIREBASE_MESSAGING_SENDER_ID
RUN npm run build

FROM caddy:2-alpine
COPY --from=build /app/dist /srv
