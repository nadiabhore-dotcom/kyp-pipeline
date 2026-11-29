# The pipeline as a small, unprivileged container. No dependencies to install:
# the code uses only Node's standard library.
FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY tools ./tools
COPY keys ./keys

# Run as the image's unprivileged "node" user (uid 1000), never root
USER node
ENTRYPOINT ["node"]
CMD ["src/cycle.mjs"]
