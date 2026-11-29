FROM node:22-alpine
WORKDIR /app
COPY . .
# The live setup is written here at run time. Compose mounts a volume over it.
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 8080
CMD ["node", "server.js"]
