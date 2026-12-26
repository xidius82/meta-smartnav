# SmartNav 0.2 — Google Maps per Meta Ray-Ban Display

Web App standalone dedicata a **Google Maps** su **Meta Ray-Ban Display** (600×600, display ottico additivo `#000000`, Neural Band) e **Samsung Galaxy A52**.

## Funzionalità incluse
- **Mappa (`Mappa`)**: Google Maps JavaScript API in stile ad alto contrasto (`#000000` trasparente sulle lenti), posizione GPS live, traffico attivabile, zoom `−/+` e modalità **Auto / Piedi / Bici / Mezzi**.
- **Ricerca (`Cerca`)**: autocomplete con **Places API (New)**, ricerca luoghi vicini (*Benzina, Parcheggi, Bar, Ristoranti, Farmacie*), preferiti salvati in `localStorage` (fino a 6) e link diretto Google Maps di fallback.
- **Indicazioni (`Passi`)**: calcolo percorso con **Routes API** (moderna, al posto della deprecata `DirectionsService`), distanza, ETA, polyline sulla mappa e lista delle svolte passo-passo in italiano.
- **Chiave API (`Key`)**: la Google Maps Platform API key si inserisce direttamente nell'app e resta **solo in locale** (`localStorage`). Nessuna chiave viene salvata nel repository.

## Configurazione Google Cloud (API Key)
1. Crea o seleziona un progetto in Google Cloud Console con fatturazione attiva (è prevista una soglia gratuita mensile).
2. Abilita solo queste 3 API:
   - **Maps JavaScript API**
   - **Places API (New)**
   - **Routes API**
3. Crea una **API key** e impostale due restrizioni di sicurezza:
   - **Application restrictions → Websites (HTTP referrers):** `https://<utente>.github.io/*`
   - **API restrictions:** limita alle sole 3 API sopra.
4. Apri SmartNav, vai su **Key**, incolla la chiave e premi **Salva e attiva**.

## Struttura file
- `index.html`: layout a 4 schede ottimizzato per 600×600 e CSP dedicata a Google Maps.
- `styles.css`: tema `#000000` ad alto contrasto con `:focus-visible` giallo (`4px`) per Neural Band.
- `app.js`: GPS (singolo e continuo), loader Google Maps JS, Places API (New), Routes API, preferiti.
- `sw.js`: Service Worker network-first (non mette in cache chiamate esterne Google).
- `manifest.webmanifest`, `icon.svg`, `icon-192.png`, `icon-512.png`, `.nojekyll`.

## Pubblicazione HTTPS e aggiunta
Pubblica su GitHub Pages (`https://<utente>.github.io/<repo>/`).
- **Meta AI** (firmware ≥ v131, senza Developer Mode): `Impostazioni dispositivo > Apps > Manage > Add a shortcut`.
- **Galaxy A52 (Chrome)**: apri l'URL → **Installa app**.

## Limite noto
Una Web App mostra mappa, traffico, ETA e istruzioni passo-passo statiche/aggiornabili; la **navigazione turn-by-turn vocale e continua in tempo reale mentre guidi** richiede il passaggio all'app Android nativa (Kotlin + Google Navigation SDK + Meta Wearables Device Access Toolkit).
