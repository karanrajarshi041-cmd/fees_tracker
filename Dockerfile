# Tuition Tracker — small image; the only dependency is hash-wasm (Argon2id,
# pure WebAssembly, so no native build tools are needed here).
FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js password.js ./
COPY public ./public
COPY seed.js ./
COPY TuitionTracker.apk ./

# Records live here — mount a volume on this path to keep them across deploys.
VOLUME ["/data"]
RUN mkdir -p /data && chown -R node:node /data /app
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
