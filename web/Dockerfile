FROM node:22-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY . .
RUN mkdir -p /data/photos && chown node:node /data/photos
USER node
EXPOSE 8000
CMD ["node", "server.js"]
