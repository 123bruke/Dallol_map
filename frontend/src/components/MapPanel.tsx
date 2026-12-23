// 2D map panel using MapLibre GL
import { useEffect, useRef } from 'react'
import maplibregl, { type GeoJSONSource, type Map as MapLibreMap } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { Center, GeoFeature, Layer } from '../types'
import { categoryColor, geojsonBounds } from '../utils'

interface MapPanelProps {
  features: GeoFeature[]
  layers: Layer[]
  visibleLayers: Record<string, boolean>
  center: Center | null
  onSelect: (feature: GeoFeature | null) => void
}

// Map style configuration using OpenStreetMap tiles
const STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      attribution: '© OpenStreetMap contributors',
    },
  },
  layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
}

// Add index to features for DOM selection
function withIndex(features: GeoFeature[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: features.map((feature, index) => ({
      type: 'Feature',
      geometry: (feature.geometry ?? null) as GeoJSON.Geometry | null,
      properties: { ...feature.properties, _smIndex: index },
    })) as GeoJSON.Feature[],
  }
}

export default function MapPanel({
  features,
  layers,
  visibleLayers,
  center,
  onSelect,
}: MapPanelProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const readyRef = useRef(false)
  // Keep references to props for syncing
  const featuresRef = useRef(features)
  const layersRef = useRef(layers)
  const visibleRef = useRef(visibleLayers)
  const onSelectRef = useRef(onSelect)
  featuresRef.current = features
  layersRef.current = layers
  visibleRef.current = visibleLayers
  onSelectRef.current = onSelect

  // Determine which layer IDs to interact with based on visible layers
  const activeClickLayers = (map: MapLibreMap): string[] => {
    const style = map.getStyle()
    if (!style) return []
    const ids = layersRef.current
      .filter((layer) => visibleRef.current[layer.id] !== false)
      .flatMap((layer) => [`sm-pt-${layer.id}`, `sm-line-${layer.id}`, `sm-fill-${layer.id}`])
    return ids.filter((id) => Boolean(style.layers?.some((layer) => layer.id === id)))
  }

  // Sync GeoJSON data and layer visibility with the map
  const syncLayers = () => {
    const map = mapRef.current
    if (!map || !readyRef.current) return
    if (!map.getStyle()) return

    const keepLayers = new Set<string>()
    const keepSources = new Set<string>()

    layersRef.current.forEach((layer) => {
      const color = categoryColor(layer.id)
      // Create indexed GeoJSON data for this layer's features
      const data = withIndex(
        featuresRef.current.filter(
          (feature) => (feature.properties?.category ?? 'other') === layer.id,
        ),
      )
      const sourceId = `sm-src-${layer.id}`
      const pointId = `sm-pt-${layer.id}`
      const lineId = `sm-line-${layer.id}`
      const fillId = `sm-fill-${layer.id}`
      keepSources.add(sourceId)
      keepLayers.add(pointId)
      keepLayers.add(lineId)
      keepLayers.add(fillId)

      // Add or update the source
      const source = map.getSource(sourceId) as GeoJSONSource | undefined
      if (source) source.setData(data)
      else map.addSource(sourceId, { type: 'geojson', data })

      const visibility = visibleRef.current[layer.id] === false ? 'none' : 'visible'

      // Add fill layer for polygons if not exists
      if (!map.getLayer(fillId)) {
        map.addLayer({
          id: fillId,
          type: 'fill',
          source: sourceId,
          filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
          paint: { 'fill-color': color, 'fill-opacity': 0.28, 'fill-outline-color': '#000000' },
        })
      }
      // Add line layer for polygon boundaries if not exists
      if (!map.getLayer(lineId)) {
        map.addLayer({
          id: lineId,
          type: 'line',
          source: sourceId,
          filter: ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]],
          paint: { 'line-color': color, 'line-width': 2.5 },
        })
      }
      // Add circle layer for points if not exists
      if (!map.getLayer(pointId)) {
        map.addLayer({
          id: pointId,
          type: 'circle',
          source: sourceId,
          filter: ['==', ['geometry-type'], 'Point'],
          paint: {
            'circle-color': color,
            'circle-radius': 6,
            'circle-stroke-width': 1.5,
            'circle-stroke-color': '#ffffff',
          },
        })
      }

      // Set visibility for all three layer types
      map.setLayoutProperty(fillId, 'visibility', visibility)
      map.setLayoutProperty(lineId, 'visibility', visibility)
      map.setLayoutProperty(pointId, 'visibility', visibility)
    })

    // Remove temporary layers that are no longer needed
    ;(map.getStyle()?.layers ?? [])
      .map((layer) => layer.id)
      .filter((id) => id.startsWith('sm-') && !keepLayers.has(id) && id !== 'sm-center-ring')
      .forEach((id) => map.removeLayer(id))

    Object.keys(map.getStyle()?.sources ?? {})
      .filter((id) => id.startsWith('sm-src-') && !keepSources.has(id))
      .forEach((id) => map.removeSource(id))

    // Add center marker if center coordinates provided
    if (center) {
      const centerData: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [center.lon, center.lat] },
            properties: {},
          },
        ],
      }
      const centerSource = map.getSource('sm-center') as GeoJSONSource | undefined
      if (centerSource) centerSource.setData(centerData)
      else map.addSource('sm-center', { type: 'geojson', data: centerData })
      if (!map.getLayer('sm-center-ring')) {
        map.addLayer({
          id: 'sm-center-ring',
          type: 'circle',
          source: 'sm-center',
          paint: {
            'circle-color': 'rgba(0, 0, 0, 0.08)',
            'circle-radius': 9,
            'circle-stroke-width': 2,
            'circle-stroke-color': '#000000',
          },
        })
      }
    }
  }

  // Initialize the MapLibre map
  useEffect(() => {
    if (!containerRef.current) return
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: STYLE,
      center: [39.2699, 8.5417], // Default center coordinates
      zoom: 11,
      attributionControl: { compact: true },
    })
    map.addControl(new maplibregl.NavigationControl(), 'top-right')
    map.addControl(new maplibregl.ScaleControl(), 'bottom-left')
    mapRef.current = map

    map.on('load', () => {
      readyRef.current = true
      syncLayers()
    })

    // Handle click events to select features
    map.on('click', (event) => {
      const hitLayers = activeClickLayers(map)
      if (hitLayers.length === 0) return
      const hits = map.queryRenderedFeatures(event.point, { layers: hitLayers })
      if (!hits.length) {
        onSelectRef.current(null)
        return
      }
      const index = Number(hits[0].properties?._smIndex)
      onSelectRef.current(Number.isFinite(index) ? featuresRef.current[index] ?? null : null)
    })

    // Change cursor when hovering over features
    map.on('mousemove', (event) => {
      const hitLayers = activeClickLayers(map)
      const hits = hitLayers.length
        ? map.queryRenderedFeatures(event.point, { layers: hitLayers })
        : []
      map.getCanvas().style.cursor = hits.length ? 'pointer' : ''
    })

    // Handle window resize
    const handleResize = () => map.resize()
    window.addEventListener('resize', handleResize)

    return () => {
      window.removeEventListener('resize', handleResize)
      map.remove()
      mapRef.current = null
      readyRef.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Sync layers when features/layers/visibleLayers/center change
  useEffect(() => {
    syncLayers()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [features, layers, visibleLayers, center])

  // Fit map bounds to features when they change
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const run = () => {
      const bounds = geojsonBounds(features)
      if (bounds) {
        const [[minLon, minLat], [maxLon, maxLat]] = bounds
        if (minLon === maxLon && minLat === maxLat) {
          // Single point: fly to zoom 14
          map.flyTo({ center: [minLon, minLat], zoom: 14, essential: true })
        } else {
          // Fit to bounds with padding
          map.fitBounds(bounds, { padding: 60, maxZoom: 15, duration: 700 })
        }
      } else if (center) {
        map.flyTo({ center: [center.lon, center.lat], zoom: 12, essential: true })
      }
    }
    if (map.loaded()) run()
    else map.once('load', run)
  }, [features, center])

  return (
    <div className="map-wrap">
      <div ref={containerRef} className="map-canvas" />
      {features.length === 0 && (
        <div className="map-hint">
          <p>No features yet. Send a request to build the map.</p>
        </div>
      )}
    </div>
  )
}