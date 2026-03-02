FROM node:19-alpine AS build

WORKDIR /my-finance

COPY package.json package.json
RUN npm install

COPY . .
RUN npm run build

FROM node:19-alpine

WORKDIR /my-finance

ENV NODE_ENV=production
USER node

COPY --from=build --chown=node /my-finance/node_modules ./node_modules
COPY --from=build --chown=node /my-finance/dist ./dist

EXPOSE 3000

CMD ["node", "./dist/main.js"]