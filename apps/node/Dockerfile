# Use lightweight official Node image
FROM node:22-alpine

# Set production environment
ENV NODE_ENV=production

# Create app directory
WORKDIR /app

# Copy dependency manifests
COPY package.json package-lock.json ./

# Install dependencies reproducibly from the lockfile
RUN npm ci --omit=dev

# Copy application files
COPY dataStore.js server.js ./
COPY public/ ./public/

# Expose port
EXPOSE 3000

# Run as the unprivileged 'node' user (uid 1000) from the base image.
# If you mount a host directory at /app/data, make it writable by uid 1000:
#   sudo chown -R 1000:1000 ./data
USER node

# Start server
CMD ["node", "server.js"]
