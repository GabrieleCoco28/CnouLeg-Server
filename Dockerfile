FROM node:20-slim

WORKDIR /app

COPY package*.json ./
RUN npm install --include=dev

COPY . .

RUN mkdir -p profile_pics content certs

EXPOSE 443

CMD ["node", "index.js"]