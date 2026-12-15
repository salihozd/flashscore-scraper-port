# Flashscore Scraper — Node.js Port (ChatGPT Codex Sites için)

Bu depo, [omkarcloud/flashscore-scraper](https://github.com/omkarcloud/flashscore-scraper)
projesinin **Node.js port'unu** içerir. Python sürümüyle aynı 50 endpoint'i,
aynı JSON çıktı şekliyle (snake_case) ve aynı hata semantiğiyle (400/404/502)
sunar — böylece RapidAPI playground'da üretilen kod `http://localhost:8000`
üzerinde değişikliksiz çalışır.

## Neden bir port gerekliydi?

Orijinal proje sunucu taraflı bir Python API'sidir (Bottle + curl_cffi).
ChatGPT Codex Sites gibi Node runtime sunan barındırma ortamlarında
çalışabilmesi için tüm çekirdek Python kodu (~6.5k satır) JavaScript'e
taşındı:

| Python | Node.js karşılığı |
|---|---|
| `bottle` + `cheroot` | `node:http` (`server.js`) |
| `curl_cffi` (Chrome TLS taklidi) | `undici.fetch` (doğrulandı: Flashscore bot koruması çalıştırmıyor) |
| `BeautifulSoup` + `lxml` | `cheerio` |
| `marshmallow` şemaları | `src/schemas.js` + `src/route_schemas.js` |
| `orjson` / `fastjson` | `JSON` (yerleşik) |
| `threading` / `ThreadPoolExecutor` | `Promise` + eşzamanlılık sınırlı `runParallel` |

## Çalıştırma

```bash
npm install
npm start                 # http://localhost:8000
PORT=9000 npm start       # başka port
```

Sağlık kontrolü:

```bash
curl "http://localhost:8000/health"
curl "http://localhost:8000/matches?sport=football"
curl "http://localhost:8000/matches/details?match=GCxZ2uHc"
```

Tüm endpoint'ler `/flashscore` önekiyle de erişilebilir
(`/flashscore/matches` = `/matches`).

### Ortam değişkenleri

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | `8000` | Dinlenecek port |
| `FLASHSCORE_PROXY` | — | `http://user:pass@host:port` biçiminde proxy (genelde gerekmez) |

## Dosya yapısı

```
server.js              HTTP sunucusu (run.py karşılığı)
src/
  config.js            PORT, retry, TTL'ler (config.py + cache_config.py)
  errors.js            hata taksonomisi (scraper_errors.py)
  refs_tables.js       referans tabloları (SPORTS, STAGES, ...)
  refs.js              ID/link çözümleyiciler (refs.py)
  parsers.js           "~¬÷" wire formatı + skalarlar (parsers.py)
  match_rows.js        maç satırı parsing (parsers.py'nin maç yarısı)
  html.js              cheerio HTML yardımcıları (parsers.py'nin HTML yarısı)
  fetch.js             transport: feed/GQL/search/page + retry + x-fsign (fetch.py)
  lookup.js            cache'li ID çözümleme (lookup.py)
  schemas.js           doğrulama alanları (schema_fields.py)
  route_schemas.js     rota şemaları (flashscore/schemas.py)
  routes.js            50 endpoint tablosu + hata eşleme (routes.py)
  matches.js           maç endpoint'leri (matches.py)
  tournaments.js       lig endpoint'leri (tournaments.py)
  teams.js             takım endpoint'leri (teams.py)
  players.js           oyuncu endpoint'leri (players.py)
  misc.js              ranking/haber endpoint'leri (misc.py)
  discovery.js         katalog/arama (discovery.py)
test/
  smoke_fetch.js       transport katmanı canlı testi
```

## Codex Sites'e deploy

Codex Sites ortamı bir Node.js sunucu süreci çalıştırabiliyorsa:

1. Depoyu Codex Sites projesine bağla / dosyaları yükle.
2. Build komutu: `npm install --omit=dev`
3. Başlat komutu: `npm start`
4. Port: platformun verdiği `PORT` ortam değişkenini kullan (kod zaten
   `process.env.PORT` okur).
5. Trafik `X-Forwarded-Proto` ile geliyorsa kod zaten sayfalama
   linklerinde https üretir.

**Önemli uyarı:** Codex Sites yalnızca statik içerik sunuyorsa, tarayıcıdan
flashscore.com'a doğrudan istek atılamaz (CORS). Bu durumda Python/Node
API'sini Render / Fly.io / Cloud Run / Railway gibi bir Node barındırma
servisine kurun ve Codex Sites'teki sayfayı bu API'yi çağıran bir
playground önyüzü yapın. Ayrıca tarayıcıdan API'ye erişim için bu sunucunun
CORS başlığı eklemesi gerekir (bkz. "CORS" bölümü).

### CORS (önyüz siteden ayrı barındırılırsa)

`server.js` içinde `res.writeHead` çağrısına şu başlıkları ekleyin:

```js
"Access-Control-Allow-Origin": "*",
"Access-Control-Allow-Headers": "Content-Type",
```

### Docker (Cloud Run / Fly.io vb.)

```dockerfile
FROM node:20-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
EXPOSE 8000
CMD ["node", "server.js"]
```

## Sınırlamalar / notlar

- TLS parmak izi taklidi (curl_cffi `impersonate=chrome`) portlanmadı;
  canlı testte Flashscore bunu zorunlu tutmadı. Bir gün 403/429 dönmeye
  başlarsa `FLASHSCORE_PROXY` ile döndürün veya undici yerine
  TLS-parmak-izi-uyumlu bir HTTP istemcisi takın.
- Python'un süreç-içi yanıt önbelleği (cache.py katmanı) bu portta
  `src/lookup.js`'in ID bağlam önbelleğiyle sınırlıdır; endpoint yanıtları
  üst katmanda (CDN/ters proxy) önbelleklenebilir.
