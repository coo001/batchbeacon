# Guest image for BatchBeacon. It is BOTH the guest-service image (Virtax unpacks its files into each machine that is
# given the service) and the machine's boot image. The two share one libc, so the node binary the service runs from the
# image's files loads the same libraries the machine has.
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY guest ./guest
# The machine itself only needs to stay alive; the work happens in the guest service Virtax's init starts.
CMD ["sleep", "infinity"]
