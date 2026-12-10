// Leaflet simulado SOLO para pruebas locales sin internet (no se publica).
(function () {
  const layers = [];
  window.__L_layers = layers;
  const chain = (o) => new Proxy(o, { get: (t, k) => (k in t ? t[k] : () => t) });
  function bounds(w, s, e, n) {
    return {
      getWest: () => w, getSouth: () => s, getEast: () => e, getNorth: () => n,
      getCenter: () => ({ lat: (s + n) / 2, lng: (w + e) / 2 }),
      pad: () => bounds(w, s, e, n), intersects: () => true,
    };
  }
  function geoBounds(obj) {
    let minx = 180, miny = 90, maxx = -180, maxy = -90;
    const feats = obj.type === 'FeatureCollection' ? obj.features : [obj];
    for (const f of feats) {
      const g = f.geometry; const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      for (const p of polys) for (const r of p) for (const [x, y] of r) {
        minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y);
      }
    }
    return bounds(minx, miny, maxx, maxy);
  }
  const L = {
    map(id, opts) {
      let center = { lat: opts.center[0], lng: opts.center[1] }; let zoom = opts.zoom; const handlers = {};
      const m = chain({
        attributionControl: { setPrefix() {} },
        on(ev, fn) { (handlers[ev] ||= []).push(fn); return m; },
        fire(ev, data) { (handlers[ev] || []).forEach((f) => f(data || {})); },
        doubleClickZoom: { disable() {}, enable() {} },
        getContainer: () => document.getElementById(id),
        distance(a, b) {
          const R = 6371000; const r = Math.PI / 180;
          const dLat = (b.lat - a.lat) * r; const dLng = (b.lng - a.lng) * r;
          const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
          return 2 * R * Math.asin(Math.sqrt(h));
        },
        getZoom: () => zoom, getCenter: () => center,
        latLngToContainerPoint(ll) {
          const k = 256 * 2 ** zoom / 360;
          return { x: (ll.lng - center.lng) * k, y: (center.lat - ll.lat) * k * 1.33 };
        },
        getBounds: () => bounds(center.lng - 0.01, center.lat - 0.006, center.lng + 0.01, center.lat + 0.006),
        setView(ll, z) { center = { lat: ll[0], lng: ll[1] }; zoom = z; m.fire('moveend'); m.fire('zoomend'); return m; },
        fitBounds() { m.fire('moveend'); return m; },
        hasLayer: (l) => !!l._on, removeLayer(l) { l._on = false; return m; }, invalidateSize() {},
      });
      window.__map = m;
      return m;
    },
    control: { zoom: () => chain({ addTo() {} }), scale: () => chain({ addTo() {} }) },
    tileLayer: () => { const t = chain({ addTo() { t._on = true; return t; } }); return t; },
    layerGroup() {
      const items = new Set();
      const g = chain({ addTo() { return g; }, clearLayers() { items.clear(); }, removeLayer(l) { items.delete(l); },
        getLayers: () => [...items], _add(l) { items.add(l); } });
      return g;
    },
    geoJSON(obj, opts) {
      const handlers = {};
      const l = chain({
        obj, opts, on(ev, fn) { handlers[ev] = fn; return l; }, click(ev) { handlers.click?.(ev || {}); },
        addTo(g) { g._add?.(l); layers.push(l); return l; }, bindTooltip(c) { l.tooltip = c; return l; },
        openTooltip() {}, closeTooltip() {}, getBounds: () => geoBounds(obj),
      });
      return l;
    },
    circle: () => chain({ setLatLng() {}, setRadius() {} }),
    polyline: () => chain({ addTo(g) { g._add?.(this); return this; } }),
    polygon: () => chain({ addTo(g) { g._add?.(this); return this; } }),
    circleMarker: () => chain({ addTo(g) { g._add?.(this); return this; } }),
    latLng: (lat, lng) => ({ lat, lng }),
    marker: () => chain({ setLatLng() {} }),
    divIcon: () => ({}),
    DomEvent: { stopPropagation() {} },
  };
  window.L = L;
}());
