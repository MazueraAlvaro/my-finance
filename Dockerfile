FROM node:19-alpine AS build

WORKDIR /my-finance

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM node:19-alpine

WORKDIR /my-finance

ENV NODE_ENV=production
# Dates are built from local components: in UTC, an expense of the evening would
# land on the next day, or month.
ENV TZ=America/Bogota
USER node

COPY --from=build --chown=node /my-finance/node_modules ./node_modules
COPY --from=build --chown=node /my-finance/dist ./dist

EXPOSE 3000

CMD ["node", "./dist/main.js"]