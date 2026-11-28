// Read another widget's collected data (e.g. the candle chart showing the key-events widget's markers).
// Cached for a few minutes so redraws and tab switches don't refetch.

let loader = async (id) => {
  const r = await fetch(`data/widgets/${encodeURIComponent(id)}.json?t=${Date.now()}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};
const cache = new Map();   // id -> {at, promise}

/** Replace how widget files are read (tests). */
export function setWidgetLoader(fn) {
  loader = fn;
  cache.clear();
}

export function loadWidget(id, maxAgeMs = 5 * 60e3) {
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.promise;
  const promise = loader(id);
  cache.set(id, { at: Date.now(), promise });
  promise.catch(() => cache.delete(id));   // a failure isn't cached
  return promise;
}
