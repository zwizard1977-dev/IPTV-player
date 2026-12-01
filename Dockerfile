# Koristimo Node.js 20 na Debian Slim bazi (stabilno i lagano)
FROM node:20-bookworm-slim

# Instalacija FFmpeg-a i CA certifikata (potrebno za HTTPS IPTV liste i transkodiranje)
RUN apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# Postavljanje radne mape unutar kontejnera
WORKDIR /app

# Kopiranje package datoteka i instalacija paketa
COPY package*.json ./
RUN npm install --legacy-peer-deps


# Kopiranje ostatka koda projekta
COPY . .

# Izgradnja Vite frontenda (stvara dist mapu)
RUN npm run build

# Postavljanje produkcijskog okruženja
ENV NODE_ENV=production
ENV PORT=3000

# Otvaranje porta
EXPOSE 3000

# Pokretanje servera pomoću tsx-a
CMD ["npx", "tsx", "server.ts"]
