/**
 * Lädt den Fragenkatalog (eigener ~1,3-MB-Chunk) bei Bedarf nach und meldet,
 * sobald er da ist. Für Komponenten im Raum, die ihn nur optional brauchen
 * (Interessen-Suche) — der Raum selbst wartet nicht darauf, die Fragen kommen
 * vom Server.
 */
import { useEffect, useState } from 'react'
import { isCatalogLoaded, loadBundledCatalog } from '@quizapp/shared'

export function useCatalogReady(enabled = true): boolean {
  const [ready, setReady] = useState(isCatalogLoaded)
  useEffect(() => {
    if (ready || !enabled) return
    let alive = true
    loadBundledCatalog()
      .then(() => alive && setReady(true))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [ready, enabled])
  return ready
}

/** Katalog im Leerlauf vorladen (nach dem Beitreten bzw. auf der Host-Einrichtung). */
export function prefetchCatalogWhenIdle(): void {
  if (isCatalogLoaded()) return
  const run = () => void loadBundledCatalog().catch(() => undefined)
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 4000 })
  else setTimeout(run, 1500)
}
