FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY bin ./bin
COPY src ./src
ENTRYPOINT ["node", "bin/prediction-markets-mcp.js", "serve"]
