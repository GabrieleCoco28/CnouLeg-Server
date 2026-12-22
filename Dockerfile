FROM node:20-slim

WORKDIR /app

COPY package*.json ./
# Le versioni esatte di package-lock.json (dev comprese: docker-compose avvia nodemon)
RUN npm ci

COPY . .

RUN mkdir -p profile_pics content certs

EXPOSE 443

CMD ["node", "index.js"]