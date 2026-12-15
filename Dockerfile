# Use lightweight official Node image
FROM node:22-alpine

# Set production environment
ENV NODE_ENV=production

# Create app directory
WORKDIR /app

# Copy dependency manifests
COPY package.json ./

# Install dependencies
RUN npm install --only=production

# Copy application files
COPY dataStore.js server.js ./
COPY public/ ./public/

# Expose port
EXPOSE 3000

# Start server
CMD ["node", "server.js"]
