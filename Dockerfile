FROM node:20-alpine

WORKDIR /app

# Install backend production dependencies
COPY backend/package*.json ./backend/
RUN cd backend && npm ci --omit=dev

# Copy application source (backend + static frontend)
COPY package*.json ./
COPY backend ./backend
COPY frontend ./frontend

ENV NODE_ENV=production \
    PORT=5000 \
    APP_TIMEZONE=Asia/Ho_Chi_Minh

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "backend/src/server.js"]
