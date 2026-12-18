FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production \
    SIGNALDROPS_PUBLIC=1 \
    PORT=8080

COPY package.json ./
COPY server.js ./
COPY public ./public

RUN mkdir -p data

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
