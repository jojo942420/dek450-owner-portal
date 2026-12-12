FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node serve.mjs ./
COPY --chown=node:node public ./public
USER node
ENV PORT=8080
CMD ["node", "serve.mjs"]
