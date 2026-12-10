FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --ignore-scripts

COPY index.html vite.config.js ./
COPY src ./src
COPY server ./server
COPY knowledge ./knowledge

RUN npm run build && npm prune --omit=dev --ignore-scripts

ENV NODE_ENV=production
ENV PORT=5060
EXPOSE 5060

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5060) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/index.js"]
