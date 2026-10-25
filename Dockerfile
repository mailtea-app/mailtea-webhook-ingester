# Build from the mailtea-webhook-ingester repo root:
#   docker build -t mailtea-webhook-ingester .
#   docker run -p 8790:8790 -e MAILTEA_WEBHOOK_SECRET=whsec_... -e DATABASE_URL=postgres://... mailtea-webhook-ingester
FROM node:22.23.4-alpine
WORKDIR /app

COPY package.json ./
RUN npm install

COPY tsconfig.json ./
COPY src ./src
RUN npx tsup src/index.ts src/server.ts --format esm --external pg

ENV NODE_ENV=production
ENV PORT=8790
EXPOSE 8790
CMD ["node", "dist/server.js"]
