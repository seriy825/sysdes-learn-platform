FROM node:24.24.0-alpine3.24 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS source
COPY . .

FROM source AS build
RUN npm run build && npm prune --omit=dev

FROM node:24.24.0-alpine3.24 AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
RUN install -d -o node -g node data/avatars
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
