# One image: the built page and the server that serves it. Data lives in /data (a volume on the NAS).
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tools/typedoc/package.json tools/typedoc/package-lock.json tools/typedoc/
RUN npm ci --prefix tools/typedoc
COPY . .
RUN npm run site && npm prune --omit=dev

FROM node:24-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/site ./site
COPY --from=build /app/package.json ./
COPY --from=build /app/server ./server
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA PORT=8080 DATA_DIR=/data NODE_ENV=production
LABEL org.opencontainers.image.source=https://github.com/RascalTwo/ingrain org.opencontainers.image.revision=$GIT_SHA
# The AI judge's Claude step runs Claude Code headless on each learner's own token (server/judge.ts).
RUN npm install -g @anthropic-ai/claude-code@2.1.341 && npm cache clean --force
RUN mkdir /data && chown 568:568 /data
USER 568:568
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD ["node", "-e", "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# node directly, not npm: npm wants a writable $HOME, and the container runs as an unprivileged uid.
CMD ["node", "server/main.ts"]
