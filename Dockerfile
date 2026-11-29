# The pipeline as a small, unprivileged container. No dependencies to install:
# the code uses only Node's standard library.
FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY tools ./tools
COPY keys ./keys

# Never root. Compose runs it as 10001, a number no host account has.
USER 10001:10001
ENTRYPOINT ["node"]
CMD ["src/cycle.mjs"]
