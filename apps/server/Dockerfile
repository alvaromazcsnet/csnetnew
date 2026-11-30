# Build: docker build -f apps/server/Dockerfile -t csnet2-server .   (from the repo root)
FROM node:22-slim AS build
WORKDIR /app
RUN npm install -g npm@11.21.3
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
RUN npm ci -w @csnet2/server
COPY apps/server apps/server
RUN npm run build -w @csnet2/server && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/apps/server/package.json apps/server/
COPY --from=build /app/apps/server/dist apps/server/dist
USER node
EXPOSE 8080
CMD ["node", "apps/server/dist/index.js"]
