// Live Map clustering: spotting a "stuck" cluster bubble.
//
// Leaflet.markercluster keeps its bubbles in sync when markers are added,
// removed or moved one at a time. While a zoom animation is running it queues
// those changes, and the Live Map moves markers every few seconds, so a bubble
// can be left on the map after the zoom ended (client: "the cluster does not
// hide even when we zoom in, the vehicles show but the cluster stays").
// After each zoom settles we look at what is on the map and, if it is
// impossible, the layer rebuilds the group from its markers.

/**
 * @param {object} p
 * @param {number} p.zoom            current map zoom
 * @param {number} p.disableAtZoom   zoom from which nothing may be clustered
 * @param {number[]} p.clusterCounts child counts of the bubbles on the map
 * @param {number} [p.doubledMarkers] vehicles drawn on their own while a bubble
 *                                    on the map still counts them (the stuck
 *                                    bubble the client saw at ordinary zooms)
 * @returns {boolean} true when the group must be rebuilt
 */
export function clustersAreStuck({ zoom, disableAtZoom, clusterCounts, doubledMarkers = 0 }) {
  if (!Array.isArray(clusterCounts) || clusterCounts.length === 0) return false
  // A vehicle is either in a bubble or on its own, never both.
  if (doubledMarkers > 0) return true
  // Closest zooms: every vehicle stands alone, so no bubble may be left.
  if (zoom >= disableAtZoom) return true
  // A bubble of one (or none) is never a real group.
  return clusterCounts.some(n => !(n >= 2))
}
