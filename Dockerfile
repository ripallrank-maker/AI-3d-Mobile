FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/mobile/package.json apps/mobile/
RUN npm ci --omit=dev -w @ai3d/server -w @ai3d/shared
COPY packages/shared packages/shared
COPY apps/server apps/server
RUN mkdir /data && chown node /data
USER node
ENV DATA_DIR=/data PORT=8787
VOLUME /data
EXPOSE 8787
WORKDIR /app/apps/server
CMD ["node", "--import", "tsx", "src/main.ts"]
