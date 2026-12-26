(() => {
  'use strict';

  const REROUTE_MIN_DIST_M = 50;
  const REROUTE_ACC_FACTOR = 1.5;
  const REROUTE_MAX_DIST_M = 120;
  const REROUTE_MAX_ACC_M = 60;
  const REROUTE_CONSECUTIVE_FIX = 3;
  const REROUTE_COOLDOWN_MS = 15000;
  const REROUTE_ERR_COOLDOWN_MS = 30000;
  const REROUTE_TIMEOUT_MS = 8000;
  const ARRIVE_NO_REROUTE_M = 40;

  const state = {
    pos: null,
    selectedDest: null,
    searchTimer: null,
    abortCtrl: null,
    map: null,
    mapReady: false,
    userMarker: null,
    destMarker: null,
    routeGeoJson: null,
    routeCoords: [],
    steps: [],
    stepIndex: 0,
    totalDist: 0,
    totalDur: 0,
    navZoom: 17,
    routeReqId: 0,
    rerouting: false,
    offRouteCount: 0,
    lastRerouteAt: 0,
    rerouteCooldownMs: REROUTE_COOLDOWN_MS,
    navigating: false,
    watchId: null,
    activeSuggestionIndex: -1,
    suggestionItems: [],
    recognition: null,
    listening: false,
    wakeLock: null,
    exited: false
  };

  const el = {
    viewSearch: document.getElementById('view-search'),
    viewRoute: document.getElementById('view-route'),
    gpsDot: document.getElementById('gpsDot'),
    gpsText: document.getElementById('gpsText'),
    retryGpsBtn: document.getElementById('retryGpsBtn'),
    exitBtn: document.getElementById('exitBtn'),
    exitConfirmOverlay: document.getElementById('exitConfirmOverlay'),
    cancelExitBtn: document.getElementById('cancelExitBtn'),
    confirmExitBtn: document.getElementById('confirmExitBtn'),
    standbyOverlay: document.getElementById('standbyOverlay'),
    reopenBtn: document.getElementById('reopenBtn'),
    searchForm: document.getElementById('searchForm'),
    destInput: document.getElementById('destInput'),
    clearDestBtn: document.getElementById('clearDestBtn'),
    voiceDestBtn: document.getElementById('voiceDestBtn'),
    searchBtn: document.getElementById('searchBtn'),
    suggestionsBox: document.getElementById('suggestionsBox'),
    turnArrow: document.getElementById('turnArrow'),
    turnDist: document.getElementById('turnDist'),
    turnText: document.getElementById('turnText'),
    turnBanner: document.querySelector('.turn-banner'),
    etaTime: document.getElementById('etaTime'),
    etaDist: document.getElementById('etaDist'),
    mapCanvas: document.getElementById('mapCanvas'),
    newSearchBtn: document.getElementById('newSearchBtn'),
    navToggleBtn: document.getElementById('navToggleBtn'),
    openMapsBtn: document.getElementById('openMapsBtn'),
    zoomInBtn: document.getElementById('zoomInBtn'),
    zoomOutBtn: document.getElementById('zoomOutBtn')
  };

  function showView(name) {
    el.viewSearch.classList.toggle('active', name === 'search');
    el.viewRoute.classList.toggle('active', name === 'route');
    if (name === 'route') {
      try {
        if (!history.state || history.state.smartnav !== 'route') {
          history.pushState({ smartnav: 'route' }, '');
        }
      } catch (_) {}
      if (state.map) setTimeout(() => state.map.resize(), 120);
    }
  }

  function syncSearchButton() {
    const hasText = el.destInput.value.trim().length > 0;
    el.searchBtn.disabled = !hasText;
    if (el.clearDestBtn) el.clearDestBtn.classList.toggle('hidden', !hasText);
  }

  function setGpsUi(status, text, showRetry) {
    el.gpsDot.className = 'gps-dot ' + status;
    el.gpsText.textContent = text;
    el.retryGpsBtn.classList.toggle('hidden', !showRetry);
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function computeBearing(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * Math.PI / 180;
    const p2 = lat2 * Math.PI / 180;
    const dl = (lon2 - lon1) * Math.PI / 180;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  function formatDist(m) {
    if (m >= 1000) return (m / 1000).toFixed(1) + ' km';
    return Math.round(m) + ' m';
  }

  function formatDur(sec) {
    const mins = Math.max(1, Math.round(sec / 60));
    if (mins < 60) return mins + ' min';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h + 'h ' + (m ? m + 'm' : '');
  }

  function arrowForManeuver(maneuver) {
    if (!maneuver) return '↑';
    if (maneuver.type === 'arrive') return '✓';
    const mod = maneuver.modifier || '';
    if (mod.includes('uturn')) return '↺';
    if (mod.includes('sharp left') || mod === 'left') return '←';
    if (mod.includes('slight left')) return '↖';
    if (mod.includes('sharp right') || mod === 'right') return '→';
    if (mod.includes('slight right')) return '↗';
    if (maneuver.type === 'roundabout' || maneuver.type === 'rotary') return '⟳';
    return '↑';
  }

  function textForManeuver(step) {
    const m = step.maneuver || {};
    const name = step.name ? ' su ' + step.name : '';
    const mod = m.modifier || '';
    const modIt = {
      'left': 'a sinistra',
      'right': 'a destra',
      'sharp left': 'stretto a sinistra',
      'sharp right': 'stretto a destra',
      'slight left': 'leggermente a sinistra',
      'slight right': 'leggermente a destra',
      'straight': 'dritto',
      'uturn': 'inversione a U'
    }[mod] || '';

    if (m.type === 'depart') return 'Parti' + name;
    if (m.type === 'arrive') return 'Sei arrivato a destinazione';
    if (m.type === 'roundabout' || m.type === 'rotary') {
      const exit = m.exit ? ', uscita ' + m.exit : '';
      return 'Alla rotonda' + exit + name;
    }
    if (m.type === 'turn' || m.type === 'end of road' || m.type === 'fork') {
      if (mod === 'uturn') return 'Fai inversione a U' + name;
      if (mod === 'straight') return 'Prosegui dritto' + name;
      return 'Gira ' + (modIt || 'avanti') + name;
    }
    if (m.type === 'on ramp' || m.type === 'off ramp') return 'Prendi lo svincolo ' + modIt + name;
    if (m.type === 'merge') return 'Immettiti ' + modIt + name;
    if (m.type === 'continue' || m.type === 'new name') return 'Prosegui dritto' + name;
    return 'Prosegui' + (modIt ? ' ' + modIt : '') + name;
  }

  function speak(text) {
    if (!('speechSynthesis' in window) || !text) return;
    try {
      if (window.speechSynthesis.speaking) window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'it-IT';
      utter.rate = 1.0;
      window.speechSynthesis.speak(utter);
    } catch (_) {}
  }

  function detectGps() {
    if (!('geolocation' in navigator)) {
      setGpsUi('err', 'GPS non supportato', false);
      return;
    }
    setGpsUi('searching', 'Rilevamento posizione…', false);
    navigator.geolocation.getCurrentPosition(p => {
      state.pos = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, heading: p.coords.heading };
      setGpsUi('ok', 'Posizione attiva (±' + Math.round(state.pos.accuracy) + ' m)', false);
      updateUserMarker();
    }, e => {
      const msgs = {
        1: 'Permesso GPS negato',
        2: 'GPS non disponibile',
        3: 'Timeout GPS'
      };
      setGpsUi('err', msgs[e.code] || 'Posizione non disponibile', true);
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  }

  function clearSuggestions() {
    el.suggestionsBox.innerHTML = '';
    el.suggestionsBox.classList.add('hidden');
    state.activeSuggestionIndex = -1;
    state.suggestionItems = [];
    el.destInput.removeAttribute('aria-activedescendant');
  }

  function dedupeAndLimitSuggestions(items) {
    const seen = new Set();
    const out = [];
    for (const item of items) {
      const key = (item.title || '').trim().toLowerCase() + '||' + (item.subtitle || '').trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= 3) break;
    }
    return out;
  }

  function selectSuggestion(item) {
    el.destInput.value = item.full;
    state.selectedDest = { label: item.full || item.title, lat: item.lat, lng: item.lng };
    clearSuggestions();
    el.destInput.blur();
    syncSearchButton();
    el.searchBtn.focus();
  }

  function setActiveSuggestion(index) {
    const buttons = el.suggestionsBox.querySelectorAll('.suggestion-btn');
    if (!buttons.length) {
      state.activeSuggestionIndex = -1;
      el.destInput.removeAttribute('aria-activedescendant');
      return;
    }
    state.activeSuggestionIndex = ((index % buttons.length) + buttons.length) % buttons.length;
    buttons.forEach((btn, i) => {
      const isActive = i === state.activeSuggestionIndex;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    const activeBtn = buttons[state.activeSuggestionIndex];
    if (activeBtn && activeBtn.id) {
      el.destInput.setAttribute('aria-activedescendant', activeBtn.id);
    }
  }

  function formatPhotonLabel(props) {
    const title = props.name || props.street || props.city || '';
    const parts = [props.housenumber ? (props.street || '') + ' ' + props.housenumber : '', props.city, props.state, props.country]
      .map(s => (s || '').trim())
      .filter((s, i, arr) => s && s !== title && arr.indexOf(s) === i);
    return {
      title: title || parts[0] || 'Luogo',
      subtitle: parts.join(', '),
      full: [title, ...parts].filter(Boolean).join(', ')
    };
  }

  function renderSuggestions(rawItems) {
    const items = dedupeAndLimitSuggestions(rawItems);
    el.suggestionsBox.innerHTML = '';
    state.activeSuggestionIndex = -1;
    state.suggestionItems = items;
    el.destInput.removeAttribute('aria-activedescendant');
    if (!items.length) { clearSuggestions(); return; }
    items.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'suggestion-opt-' + idx;
      btn.className = 'suggestion-btn';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');
      btn.textContent = item.title;
      if (item.subtitle) {
        const sub = document.createElement('span');
        sub.className = 'suggestion-sub';
        sub.textContent = item.subtitle;
        btn.appendChild(sub);
      }
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        selectSuggestion(item);
      });
      btn.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          selectSuggestion(item);
        }
      });
      el.suggestionsBox.appendChild(btn);
    });
    el.suggestionsBox.classList.remove('hidden');
  }

  async function fetchPhoton(query, signal) {
    let url = 'https://photon.komoot.io/api/?q=' + encodeURIComponent(query) + '&limit=5';
    if (state.pos) url += '&lat=' + encodeURIComponent(state.pos.lat) + '&lon=' + encodeURIComponent(state.pos.lng);
    const res = await fetch(url, { signal });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.features || []).map(f => {
      const info = formatPhotonLabel(f.properties || {});
      const coords = f.geometry && f.geometry.coordinates;
      return { title: info.title, subtitle: info.subtitle, full: info.full, lat: coords ? coords[1] : null, lng: coords ? coords[0] : null };
    });
  }

  async function fetchNominatim(query, signal, italyOnly) {
    const country = italyOnly ? '&countrycodes=it' : '';
    const nomUrl = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&accept-language=it' + country + '&q=' + encodeURIComponent(query);
    const res = await fetch(nomUrl, { signal });
    if (!res.ok) return [];
    const data = await res.json();
    return (data || []).map(p => {
      const parts = String(p.display_name || '').split(',').map(s => s.trim());
      return { title: parts[0] || query, subtitle: parts.slice(1, 4).join(', '), full: p.display_name || query, lat: p.lat ? parseFloat(p.lat) : null, lng: p.lon ? parseFloat(p.lon) : null };
    });
  }

  function normalizeQuery(q) {
    return String(q || '')
      .replace(/[,.!?;:«»"'`’]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function hasAllTokensMatch(text, query) {
    const normText = normalizeQuery(text).toLowerCase();
    const tokens = normalizeQuery(query).toLowerCase().split(' ').filter(t => t.length >= 2);
    if (!tokens.length) return false;
    return tokens.every(t => normText.includes(t));
  }

  async function fetchSuggestions(rawQuery) {
    const query = normalizeQuery(rawQuery);
    if (query.length < 3) { clearSuggestions(); return; }
    if (state.abortCtrl) state.abortCtrl.abort();
    state.abortCtrl = new AbortController();
    const signal = state.abortCtrl.signal;
    const hasItalianCap = /\b\d{5}\b/.test(query);

    if (hasItalianCap) {
      const providers = [() => fetchNominatim(query, signal, true), () => fetchPhoton(query, signal)];
      for (const run of providers) {
        try {
          const items = await run();
          if (normalizeQuery(el.destInput.value).length < 3) { clearSuggestions(); return; }
          if (items.length) { renderSuggestions(items); return; }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      clearSuggestions();
      return;
    }

    let photonItems = [];
    try {
      photonItems = await fetchPhoton(query, signal);
      if (normalizeQuery(el.destInput.value).length < 3) { clearSuggestions(); return; }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }

    const hasStrongMatch = photonItems.some(item =>
      hasAllTokensMatch((item.title || '') + ' ' + (item.subtitle || ''), query)
    );
    if (photonItems.length && hasStrongMatch) {
      renderSuggestions(photonItems);
      return;
    }

    let nomItems = [];
    try {
      nomItems = await fetchNominatim(query, signal, true);
      if (normalizeQuery(el.destInput.value).length < 3) { clearSuggestions(); return; }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }

    const combined = [...nomItems, ...photonItems];
    if (combined.length) {
      renderSuggestions(combined);
    } else {
      clearSuggestions();
    }
  }

  async function geocodeDest(query) {
    const nomUrl = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=it&q=' + encodeURIComponent(query);
    const res = await fetch(nomUrl);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data[0]) return null;
    return { label: data[0].display_name || query, lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
  }

  function ensureMap(lat, lng) {
    if (state.map) return;
    state.map = new maplibregl.Map({
      container: el.mapCanvas,
      style: 'https://tiles.openfreemap.org/styles/dark',
      center: [lng, lat],
      zoom: 13,
      pitch: 45,
      bearing: 0,
      keyboard: false,
      attributionControl: false
    });
    state.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    const collapseAttribution = () => {
      const attrib = el.mapCanvas.querySelector('details.maplibregl-ctrl-attrib');
      if (attrib) {
        attrib.removeAttribute('open');
        attrib.classList.remove('maplibregl-compact-show');
      }
      el.mapCanvas.querySelectorAll('.maplibregl-ctrl-attrib a').forEach(a => {
        a.setAttribute('tabindex', '-1');
      });
    };
    collapseAttribution();
    const canvas = state.map.getCanvas && state.map.getCanvas();
    if (canvas) canvas.setAttribute('tabindex', '-1');
    state.map.on('load', () => {
      state.mapReady = true;
      collapseAttribution();
      if (state.routeGeoJson) drawRouteOnMap(state.routeGeoJson);
    });
  }

  function drawRouteOnMap(geojson) {
    if (!state.map || !state.mapReady) return;
    if (state.map.getSource('route')) {
      state.map.getSource('route').setData(geojson);
    } else {
      state.map.addSource('route', { type: 'geojson', data: geojson });
      state.map.addLayer({
        id: 'route-casing',
        type: 'line',
        source: 'route',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#1d4ed8', 'line-width': 12, 'line-opacity': 0.7 }
      });
      state.map.addLayer({
        id: 'route-line',
        type: 'line',
        source: 'route',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#60a5fa', 'line-width': 7, 'line-opacity': 1 }
      });
    }
  }

  function updateUserMarker() {
    if (!state.map || !state.pos) return;
    if (!state.userMarker) {
      const node = document.createElement('div');
      node.className = 'marker-user';
      state.userMarker = new maplibregl.Marker({ element: node })
        .setLngLat([state.pos.lng, state.pos.lat])
        .addTo(state.map);
    } else {
      state.userMarker.setLngLat([state.pos.lng, state.pos.lat]);
    }
  }

  function updateBannerFromStep() {
    if (!state.steps.length) return;
    const step = state.steps[Math.min(state.stepIndex, state.steps.length - 1)];
    let dist = step.distance || 0;
    if (state.pos && step.maneuver && step.maneuver.location) {
      const [lon, lat] = step.maneuver.location;
      dist = haversineMeters(state.pos.lat, state.pos.lng, lat, lon);
    }
    el.turnArrow.textContent = arrowForManeuver(step.maneuver);
    el.turnDist.textContent = formatDist(dist);
    el.turnText.textContent = textForManeuver(step);
  }

  function focus3dCamera() {
    if (!state.map || !state.pos) return;
    let bearing = (typeof state.pos.heading === 'number' && !Number.isNaN(state.pos.heading)) ? state.pos.heading : 0;
    const nextStep = state.steps[state.stepIndex + 1] || state.steps[state.stepIndex];
    if (!bearing && nextStep && nextStep.maneuver && nextStep.maneuver.location) {
      const [lon, lat] = nextStep.maneuver.location;
      bearing = computeBearing(state.pos.lat, state.pos.lng, lat, lon);
    }
    state.map.easeTo({
      center: [state.pos.lng, state.pos.lat],
      zoom: state.navZoom,
      pitch: 60,
      bearing,
      duration: 900
    });
  }

  function isWithinRoute(lat, lng, coords, thresholdM) {
    if (!coords || coords.length < 2) return true;
    const R = 6371000;
    const cosLat = Math.cos(lat * Math.PI / 180);
    const px = 0;
    const py = 0;
    for (let i = 0; i < coords.length - 1; i++) {
      const [lng1, lat1] = coords[i];
      const [lng2, lat2] = coords[i + 1];
      const x1 = (lng1 - lng) * Math.PI / 180 * cosLat * R;
      const y1 = (lat1 - lat) * Math.PI / 180 * R;
      const x2 = (lng2 - lng) * Math.PI / 180 * cosLat * R;
      const y2 = (lat2 - lat) * Math.PI / 180 * R;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const lenSq = dx * dx + dy * dy;
      let t = lenSq > 0 ? ((px - x1) * dx + (py - y1) * dy) / lenSq : 0;
      t = Math.max(0, Math.min(1, t));
      const dist = Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
      if (dist <= thresholdM) return true;
    }
    return false;
  }

  async function triggerReroute() {
    if (!state.navigating || state.rerouting || !state.pos || !state.selectedDest) return;
    const reqId = state.routeReqId;
    state.rerouting = true;
    state.lastRerouteAt = Date.now();
    el.turnBanner.classList.add('rerouting');
    el.turnArrow.textContent = '⟳';
    el.turnText.textContent = 'Ricalcolo…';
    speak('Ricalcolo');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REROUTE_TIMEOUT_MS);
    const url = 'https://router.project-osrm.org/route/v1/driving/' +
      state.pos.lng + ',' + state.pos.lat + ';' +
      state.selectedDest.lng + ',' + state.selectedDest.lat +
      '?overview=full&geometries=geojson&steps=true';

    try {
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!state.navigating || reqId !== state.routeReqId) return;
      if (!res.ok) throw new Error('Reroute failed');
      const data = await res.json();
      if (!state.navigating || reqId !== state.routeReqId) return;
      const route = data.routes && data.routes[0];
      if (!route) throw new Error('No route');

      state.totalDist = route.distance || 0;
      state.totalDur = route.duration || 0;
      state.steps = (route.legs && route.legs[0] && route.legs[0].steps) || [];
      state.stepIndex = 0;
      state.routeCoords = (route.geometry && route.geometry.coordinates) || [];
      state.routeGeoJson = { type: 'Feature', geometry: route.geometry };
      state.offRouteCount = 0;
      state.rerouteCooldownMs = REROUTE_COOLDOWN_MS;

      if (state.mapReady) drawRouteOnMap(state.routeGeoJson);
      el.etaTime.textContent = formatDur(state.totalDur);
      el.etaDist.textContent = formatDist(state.totalDist);
      el.turnBanner.classList.remove('rerouting');
      updateBannerFromStep();
      if (state.steps[0]) speak(textForManeuver(state.steps[0]));
    } catch (_) {
      clearTimeout(timer);
      if (!state.navigating || reqId !== state.routeReqId) return;
      state.rerouteCooldownMs = REROUTE_ERR_COOLDOWN_MS;
      el.turnBanner.classList.remove('rerouting');
      el.turnText.textContent = 'Segnale debole — rotta precedente attiva';
    } finally {
      if (reqId === state.routeReqId) state.rerouting = false;
    }
  }

  function stopNavigation() {
    if (state.watchId !== null) {
      navigator.geolocation.clearWatch(state.watchId);
      state.watchId = null;
    }
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (_) {}
    }
    state.navigating = false;
    state.rerouting = false;
    state.offRouteCount = 0;
    el.turnBanner.classList.remove('rerouting');
    el.navToggleBtn.textContent = 'Avvia';
    el.navToggleBtn.classList.remove('active');
  }

  function startNavigation() {
    if (!('geolocation' in navigator)) return;
    state.navigating = true;
    state.offRouteCount = 0;
    el.navToggleBtn.textContent = 'Stop';
    el.navToggleBtn.classList.add('active');
    focus3dCamera();
    if (state.steps[state.stepIndex]) speak(textForManeuver(state.steps[state.stepIndex]));

    state.watchId = navigator.geolocation.watchPosition(p => {
      state.pos = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, heading: p.coords.heading };
      updateUserMarker();

      // Verifica off-route (anti-jitter: 3 fix consecutivi, cooldown 15s, no vicino all'arrivo)
      if (!state.rerouting && state.routeCoords.length > 1 && state.selectedDest) {
        const distToDest = haversineMeters(state.pos.lat, state.pos.lng, state.selectedDest.lat, state.selectedDest.lng);
        const acc = state.pos.accuracy || 0;
        if (distToDest > ARRIVE_NO_REROUTE_M && acc <= REROUTE_MAX_ACC_M) {
          const threshold = Math.min(REROUTE_MAX_DIST_M, Math.max(REROUTE_MIN_DIST_M, acc * REROUTE_ACC_FACTOR));
          if (!isWithinRoute(state.pos.lat, state.pos.lng, state.routeCoords, threshold)) {
            state.offRouteCount += 1;
            if (state.offRouteCount >= REROUTE_CONSECUTIVE_FIX && Date.now() - state.lastRerouteAt >= state.rerouteCooldownMs) {
              triggerReroute();
              return;
            }
          } else {
            state.offRouteCount = 0;
          }
        }
      }

      if (!state.rerouting) {
        const nextStep = state.steps[state.stepIndex + 1];
        if (nextStep && nextStep.maneuver && nextStep.maneuver.location) {
          const [lon, lat] = nextStep.maneuver.location;
          if (haversineMeters(state.pos.lat, state.pos.lng, lat, lon) < 35) {
            state.stepIndex += 1;
            speak(textForManeuver(nextStep));
          }
        }
        updateBannerFromStep();
      }
      focus3dCamera();
    }, () => {
      el.turnText.textContent = 'GPS perso durante la navigazione';
    }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 });
  }

  function setRouteControlsEnabled(enabled) {
    el.zoomInBtn.disabled = !enabled;
    el.zoomOutBtn.disabled = !enabled;
    el.openMapsBtn.disabled = !enabled;
  }

  async function startRoute() {
    const raw = normalizeQuery(el.destInput.value);
    if (!raw) { syncSearchButton(); return; }
    const reqId = ++state.routeReqId;
    stopNavigation();
    state.steps = [];
    el.navToggleBtn.disabled = true;
    setRouteControlsEnabled(false);
    clearSuggestions();
    showView('route');
    el.turnArrow.textContent = '…';
    el.turnDist.textContent = 'Calcolo';
    el.turnText.textContent = raw;
    el.etaTime.textContent = '—';
    el.etaDist.textContent = '—';

    let dest = state.selectedDest;
    if (!dest || dest.lat === null) {
      dest = await geocodeDest(raw);
      if (reqId !== state.routeReqId) return;
      if (!dest) {
        el.turnArrow.textContent = '!';
        el.turnDist.textContent = 'Non trovato';
        el.turnText.textContent = 'Prova con un altro indirizzo';
        el.newSearchBtn?.focus();
        return;
      }
      state.selectedDest = dest;
    }

    ensureMap(dest.lat, dest.lng);
    if (state.destMarker) state.destMarker.remove();
    const dNode = document.createElement('div');
    dNode.className = 'marker-dest';
    state.destMarker = new maplibregl.Marker({ element: dNode })
      .setLngLat([dest.lng, dest.lat])
      .addTo(state.map);

    if (!state.pos) {
      el.turnArrow.textContent = '📍';
      el.turnDist.textContent = 'Senza GPS';
      el.turnText.textContent = 'Attiva GPS per il percorso live';
      state.map.jumpTo({ center: [dest.lng, dest.lat], zoom: 15, pitch: 45 });
      el.newSearchBtn?.focus();
      return;
    }

    updateUserMarker();
    const url = 'https://router.project-osrm.org/route/v1/driving/' +
      state.pos.lng + ',' + state.pos.lat + ';' +
      dest.lng + ',' + dest.lat +
      '?overview=full&geometries=geojson&steps=true';

    try {
      const res = await fetch(url);
      if (reqId !== state.routeReqId) return;
      if (!res.ok) throw new Error('Errore percorso');
      const data = await res.json();
      if (reqId !== state.routeReqId) return;
      const route = data.routes && data.routes[0];
      if (!route) throw new Error('Nessun percorso');

      state.totalDist = route.distance || 0;
      state.totalDur = route.duration || 0;
      state.steps = (route.legs && route.legs[0] && route.legs[0].steps) || [];
      state.stepIndex = 0;
      state.routeCoords = (route.geometry && route.geometry.coordinates) || [];

      el.etaTime.textContent = formatDur(state.totalDur);
      el.etaDist.textContent = formatDist(state.totalDist);
      updateBannerFromStep();
      el.navToggleBtn.disabled = !(state.steps.length > 0 && state.pos);
      setRouteControlsEnabled(true);

      state.routeGeoJson = { type: 'Feature', geometry: route.geometry };
      if (state.mapReady) drawRouteOnMap(state.routeGeoJson);

      const coords = route.geometry.coordinates;
      const bounds = coords.reduce(
        (b, c) => b.extend(c),
        new maplibregl.LngLatBounds(coords[0], coords[0])
      );
      state.map.fitBounds(bounds, { padding: 36, pitch: 40, duration: 700 });
      if (!el.navToggleBtn.disabled) el.navToggleBtn.focus();
    } catch (_) {
      if (reqId !== state.routeReqId) return;
      el.turnArrow.textContent = '!';
      el.turnDist.textContent = 'Errore';
      el.turnText.textContent = 'Percorso non calcolabile';
      el.newSearchBtn?.focus();
    }
  }

  function openExternalGoogleMaps() {
    const dest = state.selectedDest && state.selectedDest.lat !== null
      ? state.selectedDest.lat + ',' + state.selectedDest.lng
      : el.destInput.value.trim();
    if (!dest) return;
    const origin = state.pos ? '&origin=' + encodeURIComponent(state.pos.lat + ',' + state.pos.lng) : '';
    const url = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(dest) + '&travelmode=driving&dir_action=navigate' + origin;
    const win = window.open(url, '_blank');
    if (win) win.opener = null;
  }

  // Events
  el.retryGpsBtn.addEventListener('click', detectGps);
  function handleDestInput() {
    state.selectedDest = null;
    syncSearchButton();
    clearTimeout(state.searchTimer);
    const val = el.destInput.value.trim();
    if (!val) {
      if (state.abortCtrl) state.abortCtrl.abort();
      clearSuggestions();
      return;
    }
    state.searchTimer = setTimeout(() => fetchSuggestions(val), 280);
  }

  ['input', 'change', 'search'].forEach(evt => {
    el.destInput.addEventListener(evt, handleDestInput);
  });

  el.destInput.addEventListener('keyup', () => {
    if (!el.destInput.value.trim()) {
      state.selectedDest = null;
      syncSearchButton();
      clearTimeout(state.searchTimer);
      if (state.abortCtrl) state.abortCtrl.abort();
      clearSuggestions();
    }
  });

  el.destInput.addEventListener('keydown', e => {
    const isOpen = !el.suggestionsBox.classList.contains('hidden');
    if (e.key === 'ArrowDown' && isOpen) {
      e.preventDefault();
      setActiveSuggestion(state.activeSuggestionIndex + 1);
    } else if (e.key === 'ArrowUp' && isOpen) {
      e.preventDefault();
      setActiveSuggestion(state.activeSuggestionIndex - 1);
    } else if (e.key === 'Enter' && isOpen && state.activeSuggestionIndex >= 0) {
      const item = state.suggestionItems[state.activeSuggestionIndex];
      if (item) {
        e.preventDefault();
        selectSuggestion(item);
      }
    }
  });

  function handleBackAction() {
    if (state.exited) return true;
    if (el.exitConfirmOverlay && !el.exitConfirmOverlay.classList.contains('hidden')) {
      el.exitConfirmOverlay.classList.add('hidden');
      el.exitBtn?.focus();
      return true;
    }
    if (!el.suggestionsBox.classList.contains('hidden')) {
      clearSuggestions();
      el.destInput.focus();
      return true;
    }
    if (el.viewRoute.classList.contains('active')) {
      el.newSearchBtn.click();
      return true;
    }
    return false;
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' || e.key === 'BrowserBack' || e.key === 'GoBack') {
      if (handleBackAction()) e.preventDefault();
    }
  });

  window.addEventListener('popstate', () => {
    handleBackAction();
  });

  function clearDestination() {
    el.destInput.value = '';
    state.selectedDest = null;
    clearTimeout(state.searchTimer);
    if (state.abortCtrl) state.abortCtrl.abort();
    clearSuggestions();
    syncSearchButton();
    el.destInput.focus();
  }

  function startVoiceInput() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      el.voiceDestBtn.setAttribute('aria-label', 'Dettatura vocale non supportata');
      el.destInput.focus();
      return;
    }
    if (state.listening && state.recognition) {
      try { state.recognition.stop(); } catch (_) {}
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = 'it-IT';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      state.recognition = rec;
      state.listening = true;
      el.voiceDestBtn.classList.add('listening');
      rec.onresult = event => {
        const transcript = normalizeQuery(event.results?.[0]?.[0]?.transcript || '');
        if (transcript) {
          el.destInput.value = transcript;
          handleDestInput();
        }
      };
      rec.onerror = () => {
        el.destInput.focus();
      };
      rec.onend = () => {
        state.listening = false;
        state.recognition = null;
        el.voiceDestBtn.classList.remove('listening');
      };
      rec.start();
    } catch (_) {
      state.listening = false;
      state.recognition = null;
      el.voiceDestBtn.classList.remove('listening');
      el.destInput.focus();
    }
  }

  async function cleanupAndExit() {
    state.exited = true;
    state.routeReqId += 1;
    clearTimeout(state.searchTimer);
    if (state.abortCtrl) {
      try { state.abortCtrl.abort(); } catch (_) {}
      state.abortCtrl = null;
    }
    if (state.watchId !== null) {
      try { navigator.geolocation.clearWatch(state.watchId); } catch (_) {}
      state.watchId = null;
    }
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (_) {}
    }
    if (state.recognition) {
      try { state.recognition.stop(); } catch (_) {}
      state.recognition = null;
      state.listening = false;
    }
    if (state.wakeLock) {
      try { await state.wakeLock.release(); } catch (_) {}
      state.wakeLock = null;
    }
    if (state.map) {
      try { state.map.remove(); } catch (_) {}
      state.map = null;
      state.mapReady = false;
      state.userMarker = null;
      state.destMarker = null;
    }
    state.navigating = false;
    state.rerouting = false;

    const appRoot = document.querySelector('.app');
    if (appRoot) appRoot.classList.add('hidden');
    el.exitConfirmOverlay?.classList.add('hidden');
    el.standbyOverlay?.classList.remove('hidden');
    state.exitedAt = Date.now();
    setTimeout(() => {
      if (state.exited) el.reopenBtn?.focus();
    }, 600);

    try { sessionStorage.clear(); } catch (_) {}
    if ('caches' in window) {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      } catch (_) {}
    }
    if ('serviceWorker' in navigator) {
      try {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.unregister()));
      } catch (_) {}
    }
    try { window.close(); } catch (_) {}
  }

  if (el.exitBtn) {
    el.exitBtn.addEventListener('click', () => {
      try {
        history.pushState({ smartnav: 'exit' }, '');
      } catch (_) {}
      el.exitConfirmOverlay?.classList.remove('hidden');
      el.cancelExitBtn?.focus();
    });
  }
  if (el.cancelExitBtn) {
    el.cancelExitBtn.addEventListener('click', () => {
      el.exitConfirmOverlay?.classList.add('hidden');
      el.exitBtn?.focus();
    });
  }
  if (el.confirmExitBtn) {
    el.confirmExitBtn.addEventListener('click', cleanupAndExit);
  }
  if (el.reopenBtn) {
    el.reopenBtn.addEventListener('click', () => {
      if (state.exitedAt && Date.now() - state.exitedAt < 800) return;
      window.location.reload();
    });
  }

  if (el.clearDestBtn) {
    el.clearDestBtn.addEventListener('click', clearDestination);
  }

  if (el.voiceDestBtn) {
    el.voiceDestBtn.addEventListener('click', startVoiceInput);
  }

  el.searchForm.addEventListener('submit', e => {
    e.preventDefault();
    startRoute();
  });

  el.newSearchBtn.addEventListener('click', () => {
    state.routeReqId += 1;
    stopNavigation();
    showView('search');
    el.destInput.focus();
  });

  el.navToggleBtn.addEventListener('click', () => {
    if (el.navToggleBtn.disabled) return;
    if (state.navigating) stopNavigation();
    else startNavigation();
  });

  el.openMapsBtn.addEventListener('click', openExternalGoogleMaps);
  el.zoomInBtn.addEventListener('click', () => {
    state.navZoom = Math.min(19, state.navZoom + 1);
    if (state.map) state.map.zoomTo(state.navZoom, { duration: 250 });
  });
  el.zoomOutBtn.addEventListener('click', () => {
    state.navZoom = Math.max(12, state.navZoom - 1);
    if (state.map) state.map.zoomTo(state.navZoom, { duration: 250 });
  });

  syncSearchButton();
  detectGps();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
    });
  }
})();
