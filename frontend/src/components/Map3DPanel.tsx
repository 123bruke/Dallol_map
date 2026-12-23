// 3D map panel powered by CesiumJS.
// Features: realistic buildings (Google Photorealistic 3D Tiles or extruded GeoJSON),
// satellite/OSM imagery, optional terrain, cat tracking and monochrome controls.
import { useEffect, useMemo, useRef, useState } from 'react'
import * as Cesium from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import type { CatTrack, CatTrackPoint, Center, GeoFeature, Layer } from '../types'
import { categoryColor, categoryOf, featureTitle, geojsonBounds, geometryCenter } from '../utils'

interface Map3DPanelProps {
  features: GeoFeature[]
  layers: Layer[]
  visibleLayers: Record<string, boolean>
  center: Center | null
  selected: GeoFeature | null
  onSelect: (feature: GeoFeature | null) => void
  // Optional live cat tracking records. Real positions only; no simulated data.
  cats?: CatTrack[]
}

// Default camera center when no feature data is present.
const DEFAULT_CENTER = { lat: 8.5417, lon: 39.2699 }

// Categories that are flat land cover instead of buildings.
const FLAT_CATEGORIES = new Set([
  'park',
  'water',
  'lake',
  'river',
  'forest',
  'landuse',
  'boundary',
  'natural',
  'greenery',
  'area',
])

// Simple cat face icon used as a 3D billboard (no external asset needed).
const CAT_ICON = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="29" fill="#ffffff" stroke="#000000" stroke-width="3"/>
    <path d="M19 27 L17 12 L29 19 A15 15 0 1 1 35 19 L47 12 L45 27 A15 15 0 1 1 19 27 Z" fill="#111111"/>
    <circle cx="26" cy="31" r="2.6" fill="#ffffff"/>
    <circle cx="38" cy="31" r="2.6" fill="#ffffff"/>
    <path d="M28 37 L32 41 L36 37" stroke="#ffffff" stroke-width="2.2" fill="none" stroke-linecap="round"/>
  </svg>`,
)}`

type Coord = [number, number]

// Feature information shown in the building info card.
interface FeatureInfoCard {
  kind: 'feature'
  title: string
  subtitle: string
  rows: Array<[string, string]>
}

// Cat information shown in the cat info card.
interface CatInfoCard {
  kind: 'cat'
  title: string
  subtitle: string
  rows: Array<[string, string]>
}

type InfoCard = FeatureInfoCard | CatInfoCard

// Runtime record for one cat entity (supports smooth position interpolation).
interface CatRuntime {
  entity: Cesium.Entity | null
  from: Cesium.Cartesian3
  to: Cesium.Cartesian3
  start: number
}

// Validate a coordinate pair.
function isCoord(value: unknown): value is Coord {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1])
  )
}

// Check WGS84 lon/lat ranges.
function validLonLat(lon: number, lat: number): boolean {
  return lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90
}

// Hash text to pick a stable color/variation.
function hashText(text: string): number {
  let hash = 0
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0
  }
  return hash
}

// Convert an unknown property to a finite number or null.
function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

// Compute building height from height or floor attributes.
function resolveFeatureHeight(feature: GeoFeature): { height: number; estimated: boolean } {
  const props = feature.properties ?? {}
  const tags = (props.tags ?? {}) as Record<string, unknown>
  const direct =
    toNumber(props.height) ??
    toNumber(tags.height) ??
    toNumber(props['building:height']) ??
    toNumber(tags['building:height']) ??
    toNumber(props.height_m)
  if (direct !== null && direct > 0) return { height: direct, estimated: false }
  const levels =
    toNumber(props['building:levels']) ??
    toNumber(tags['building:levels']) ??
    toNumber(props.levels) ??
    toNumber(props.floors)
  if (levels !== null && levels > 0) return { height: levels * 3.2, estimated: false }
  return { height: 12, estimated: true }
}

// Detect features that are building footprints.
function isBuildingFeature(feature: GeoFeature): boolean {
  const category = categoryOf(feature).toLowerCase()
  if (category.includes('building')) return true
  const props = feature.properties ?? {}
  const tags = (props.tags ?? {}) as Record<string, unknown>
  const buildingTag = String(tags.building ?? props.building ?? '').toLowerCase()
  if (buildingTag && buildingTag !== 'no') return true
  if (props['building:levels'] != null || tags['building:levels'] != null) return true
  if (props.floors != null || props.height != null) return true
  return false
}

// Convert GeoJSON ring positions to Cesium Cartesian3 points.
function ringToCartesians(ring: unknown): Cesium.Cartesian3[] {
  if (!Array.isArray(ring)) return []
  const flat: number[] = []
  for (const item of ring) {
    if (!isCoord(item)) continue
    const [lon, lat] = item
    if (!validLonLat(lon, lat)) continue
    flat.push(lon, lat)
  }
  if (flat.length < 6) return []
  return Cesium.Cartesian3.fromDegreesArray(flat)
}

// Convert GeoJSON line positions to Cesium Cartesian3 points.
function lineToCartesians(coords: unknown): Cesium.Cartesian3[] {
  return ringToCartesians(coords)
}

// Build the info card data for a feature (building or other feature).
function buildFeatureInfo(feature: GeoFeature, index: number): FeatureInfoCard {
  const props = feature.properties ?? {}
  const category = categoryOf(feature)
  const center = geometryCenter(feature)
  const { height, estimated } = resolveFeatureHeight(feature)
  const tags = (props.tags ?? {}) as Record<string, unknown>
  const levels =
    toNumber(props['building:levels']) ??
    toNumber(tags['building:levels']) ??
    toNumber(props.levels) ??
    toNumber(props.floors)
  const rows: Array<[string, string]> = [
    ['Building ID', String(feature.id ?? props.id ?? `feature-${index}`)],
    ['Name', featureTitle(feature)],
    ['Type', category],
    ['Height', `${height.toFixed(1)} m${estimated ? ' (estimated)' : ''}`],
    ['Coordinates', center ? `${center[1].toFixed(6)}, ${center[0].toFixed(6)}` : 'Not available'],
    ['Floors', levels !== null ? String(levels) : 'Not available'],
  ]
  // Add remaining metadata fields.
  for (const [key, value] of Object.entries(props)) {
    if (['name', 'title', 'category', 'height', 'height_m', 'floors', 'levels', 'building:levels'].includes(key)) {
      continue
    }
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value ?? '—')
    if (text.length > 160) continue
    rows.push([key, text])
  }
  return { kind: 'feature', title: featureTitle(feature), subtitle: category, rows }
}

// Build info card data for a cat.
function buildCatInfo(cat: CatTrack): CatInfoCard {
  const rows: Array<[string, string]> = [
    ['Cat ID', cat.id],
    ['Name', cat.name || cat.id],
    ['Latitude', cat.lat.toFixed(6)],
    ['Longitude', cat.lon.toFixed(6)],
    ['Status', cat.status],
    ['Last updated', cat.lastUpdated ?? 'Not available'],
    ['Speed', cat.speed !== undefined ? `${cat.speed.toFixed(1)} m/s` : 'Not available'],
    ['Direction', cat.heading !== undefined ? `${cat.heading.toFixed(0)}°` : 'Not available'],
    ['Tracking history', `${cat.history?.length ?? 0} points`],
  ]
  return { kind: 'cat', title: cat.name || cat.id, subtitle: `Cat · ${cat.status}`, rows }
}

// Derive cat records from features that carry tracking properties.
function deriveCatsFromFeatures(features: GeoFeature[]): CatTrack[] {
  const cats: CatTrack[] = []
  for (const feature of features) {
    const props = feature.properties ?? {}
    const category = categoryOf(feature).toLowerCase()
    const kind = String(props.kind ?? props.entity_type ?? props.tracking_type ?? '').toLowerCase()
    const isCat =
      category === 'cat' ||
      category === 'cats' ||
      category === 'cat_tracking' ||
      kind === 'cat' ||
      props.cat_id != null
    if (!isCat) continue
    const point = geometryCenter(feature)
    const lat = toNumber(props.lat) ?? toNumber(props.latitude) ?? point?.[1] ?? null
    const lon = toNumber(props.lon) ?? toNumber(props.longitude) ?? point?.[0] ?? null
    if (lat === null || lon === null || !validLonLat(lon, lat)) continue
    const id = String(props.cat_id ?? props.id ?? feature.id ?? `cat-${cats.length}`)
    const rawStatus = String(props.status ?? props.tracking_status ?? '').toLowerCase()
    const status = rawStatus === 'active' || rawStatus === 'inactive' || rawStatus === 'unavailable' ? rawStatus : 'active'
    const rawHistory = Array.isArray(props.history) ? props.history : Array.isArray(props.track) ? props.track : []
    const history: CatTrackPoint[] = []
    for (const item of rawHistory) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      const hLat = toNumber(row.lat) ?? toNumber(row.latitude)
      const hLon = toNumber(row.lon) ?? toNumber(row.longitude)
      if (hLat === null || hLon === null || !validLonLat(hLon, hLat)) continue
      history.push({
        lat: hLat,
        lon: hLon,
        timestamp: typeof row.timestamp === 'string' ? row.timestamp : undefined,
        altitude: toNumber(row.altitude) ?? undefined,
      })
    }
    cats.push({
      id,
      name: typeof props.name === 'string' && props.name.trim() ? props.name : String(props.cat_name ?? id),
      lat,
      lon,
      status,
      lastUpdated: typeof props.last_updated === 'string' ? props.last_updated : typeof props.updated_at === 'string' ? props.updated_at : undefined,
      speed: toNumber(props.speed) ?? undefined,
      heading: toNumber(props.heading) ?? toNumber(props.direction) ?? undefined,
      history,
    })
  }
  return cats
}

// Merge explicit cat records with feature-derived records, without duplicates.
function mergeCats(explicit: CatTrack[], features: GeoFeature[]): CatTrack[] {
  const map = new Map<string, CatTrack>()
  for (const cat of explicit) {
    if (validLonLat(cat.lon, cat.lat)) map.set(cat.id, cat)
  }
  for (const cat of deriveCatsFromFeatures(features)) {
    if (!map.has(cat.id)) map.set(cat.id, cat)
  }
  return Array.from(map.values())
}

// Build trail positions from recorded history plus the current position.
function trailPositions(cat: CatTrack): Cesium.Cartesian3[] {
  const points: Cesium.Cartesian3[] = []
  for (const item of cat.history ?? []) {
    if (!validLonLat(item.lon, item.lat)) continue
    points.push(Cesium.Cartesian3.fromDegrees(item.lon, item.lat, item.altitude ?? 6))
  }
  if (validLonLat(cat.lon, cat.lat)) {
    points.push(Cesium.Cartesian3.fromDegrees(cat.lon, cat.lat, 6))
  }
  return points
}

// Fly the camera to fit all features, or to the center/fallback location.
function flyToData(
  viewer: Cesium.Viewer,
  features: GeoFeature[],
  center: Center | null,
  duration: number,
) {
  viewer.trackedEntity = undefined
  const bounds = geojsonBounds(features)
  let west = DEFAULT_CENTER.lon - 0.02
  let south = DEFAULT_CENTER.lat - 0.015
  let east = DEFAULT_CENTER.lon + 0.02
  let north = DEFAULT_CENTER.lat + 0.015
  if (bounds) {
    west = bounds[0][0]
    south = bounds[0][1]
    east = bounds[1][0]
    north = bounds[1][1]
  } else if (center) {
    west = center.lon - 0.02
    south = center.lat - 0.015
    east = center.lon + 0.02
    north = center.lat + 0.015
  }
  // Expand very small rectangles so the camera does not get too close.
  const minSpan = 0.004
  if (east - west < minSpan) {
    const mid = (east + west) / 2
    west = mid - minSpan / 2
    east = mid + minSpan / 2
  }
  if (north - south < minSpan) {
    const mid = (north + south) / 2
    south = mid - minSpan / 2
    north = mid + minSpan / 2
  }
  const rectangle = Cesium.Rectangle.fromDegrees(west, south, east, north)
  const sphere = Cesium.BoundingSphere.fromRectangle3D(rectangle, viewer.scene.globe.ellipsoid)
  const range = Math.max(sphere.radius * 2.2, 350)
  viewer.camera.flyToBoundingSphere(sphere, {
    duration,
    offset: new Cesium.HeadingPitchRange(
      Cesium.Math.toRadians(15),
      Cesium.Math.toRadians(-45),
      range,
    ),
  })
}

// Return the display color for a cat billboard by status.
function catStatusColor(status: CatTrack['status']): Cesium.Color {
  if (status === 'active') return Cesium.Color.WHITE
  if (status === 'inactive') return Cesium.Color.WHITE.withAlpha(0.55)
  return Cesium.Color.WHITE.withAlpha(0.25)
}

// Main CesiumJS 3D panel component.
export default function Map3DPanel({
  features,
  layers,
  visibleLayers,
  center,
  selected,
  onSelect,
  cats,
}: Map3DPanelProps) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<Cesium.Viewer | null>(null)
  const featureDsRef = useRef<Cesium.CustomDataSource | null>(null)
  const catDsRef = useRef<Cesium.CustomDataSource | null>(null)
  const osmLayerRef = useRef<Cesium.ImageryLayer | null>(null)
  const satelliteLayerRef = useRef<Cesium.ImageryLayer | null>(null)
  const googleTilesetRef = useRef<Cesium.Cesium3DTileset | null>(null)
  const osmBuildingsRef = useRef<Cesium.Cesium3DTileset | null>(null)
  const featureByEntityIdRef = useRef<Map<string, GeoFeature>>(new Map())
  const catIdByEntityRef = useRef<Map<string, string>>(new Map())
  const catRuntimeRef = useRef<Map<string, CatRuntime>>(new Map())
  const fitKeyRef = useRef('')
  const onSelectRef = useRef(onSelect)
  const featuresRef = useRef(features)
  const centerRef = useRef(center)
  const catListRef = useRef<CatTrack[]>([])
  onSelectRef.current = onSelect
  featuresRef.current = features
  centerRef.current = center

  // UI state for controls and overlays.
  const [ready, setReady] = useState(false)
  const [infoCard, setInfoCard] = useState<InfoCard | null>(null)
  const [selectedCatId, setSelectedCatId] = useState<string | null>(null)
  const [tilesLoading, setTilesLoading] = useState(true)
  const [tilesetLoading, setTilesetLoading] = useState(false)
  const [satelliteOn, setSatelliteOn] = useState(false)
  const [buildingsOn, setBuildingsOn] = useState(true)
  const [catsOn, setCatsOn] = useState(true)
  const [historyOn, setHistoryOn] = useState(true)
  const [followCat, setFollowCat] = useState(false)
  const [terrainOn, setTerrainOn] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [sceneError, setSceneError] = useState<string | null>(null)

  const googleKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY
  const ionToken = import.meta.env.VITE_CESIUM_ION_TOKEN
  const hasIonToken = Boolean(ionToken)

  // Merge real cat tracking records from props and feature properties.
  const catList = useMemo(() => mergeCats(cats ?? [], features), [cats, features])
  catListRef.current = catList

  const selectedCat = selectedCatId ? catList.find((cat) => cat.id === selectedCatId) ?? null : null
  const activeInfo: InfoCard | null = selectedCat ? buildCatInfo(selectedCat) : infoCard

  // Create the Cesium viewer once and clean it up on unmount.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let viewer: Cesium.Viewer
    let destroyed = false

    try {
      if (ionToken) Cesium.Ion.defaultAccessToken = ionToken
      const osmProvider = new Cesium.UrlTemplateImageryProvider({
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        credit: '© OpenStreetMap contributors',
        maximumLevel: 19,
      })
      const baseLayer = new Cesium.ImageryLayer(osmProvider)
      baseLayer.saturation = 0
      baseLayer.contrast = 1.08

      viewer = new Cesium.Viewer(container, {
        baseLayer,
        baseLayerPicker: false,
        geocoder: false,
        homeButton: false,
        sceneModePicker: false,
        navigationHelpButton: false,
        animation: false,
        timeline: false,
        fullscreenButton: false,
        infoBox: false,
        selectionIndicator: false,
        shouldAnimate: true,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown WebGL error'
      setSceneError(`3D view could not start. WebGL may be unavailable. ${message}`)
      setTilesLoading(false)
      return
    }

    viewerRef.current = viewer
    setReady(true)

    // Keep the OSM base layer and add a satellite imagery layer (off by default).
    const osmLayer = viewer.imageryLayers.get(0)
    osmLayerRef.current = osmLayer
    const satelliteLayer = viewer.imageryLayers.addImageryProvider(
      new Cesium.UrlTemplateImageryProvider({
        url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        credit: 'Esri, Maxar, Earthstar Geographics',
        maximumLevel: 19,
      }),
    )
    satelliteLayer.show = false
    satelliteLayerRef.current = satelliteLayer

    // Add data sources for GeoJSON features and cat tracking.
    const featureDs = new Cesium.CustomDataSource('sm-features')
    const catDs = new Cesium.CustomDataSource('sm-cats')
    void viewer.dataSources.add(featureDs)
    void viewer.dataSources.add(catDs)
    featureDsRef.current = featureDs
    catDsRef.current = catDs

    // Track globe tile loading for the loading indicator.
    let previousLoading = false
    setTilesLoading(true)
    const removeProgress = viewer.scene.globe.tileLoadProgressEvent.addEventListener((count: number) => {
      const loading = count > 0
      if (loading !== previousLoading) {
        previousLoading = loading
        setTilesLoading(loading)
      }
    })
    const safetyTimer = window.setTimeout(() => setTilesLoading(false), 8000)

    // Load Google Photorealistic 3D Tiles when a Google API key is configured.
    if (googleKey) {
      setTilesetLoading(true)
      void Cesium.createGooglePhotorealistic3DTileset({ key: googleKey })
        .then((tileset) => {
          if (destroyed) {
            tileset.destroy()
            return
          }
          viewer.scene.primitives.add(tileset)
          googleTilesetRef.current = tileset
          setTilesetLoading(false)
        })
        .catch((error: unknown) => {
          if (destroyed) return
          setTilesetLoading(false)
          const message = error instanceof Error ? error.message : String(error)
          setSceneError(`Photorealistic 3D tiles are not available. ${message}`)
        })
    } else if (ionToken) {
      // Fall back to Cesium OSM Buildings when an ion token is configured.
      setTilesetLoading(true)
      void Cesium.createOsmBuildingsAsync()
        .then((tileset) => {
          if (destroyed) {
            tileset.destroy()
            return
          }
          viewer.scene.primitives.add(tileset)
          osmBuildingsRef.current = tileset
          setTilesetLoading(false)
        })
        .catch((error: unknown) => {
          if (destroyed) return
          setTilesetLoading(false)
          const message = error instanceof Error ? error.message : String(error)
          setSceneError(`OSM 3D buildings are not available. ${message}`)
        })
    }

    // Click picking for buildings and cats.
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas)
    handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      if (!viewerRef.current) return
      const picked = viewer.scene.pick(movement.position)
      const entity = picked?.id instanceof Cesium.Entity ? picked.id : null
      if (!entity) {
        onSelectRef.current(null)
        setInfoCard(null)
        setSelectedCatId(null)
        setFollowCat(false)
        return
      }
      const feature = featureByEntityIdRef.current.get(entity.id)
      if (feature) {
        const index = featuresRef.current.indexOf(feature)
        setSelectedCatId(null)
        setFollowCat(false)
        setInfoCard(buildFeatureInfo(feature, index))
        onSelectRef.current(feature)
        const isPolygon = feature.geometry?.type === 'Polygon' || feature.geometry?.type === 'MultiPolygon'
        void viewer.flyTo(entity, {
          duration: 1.2,
          offset: new Cesium.HeadingPitchRange(
            Cesium.Math.toRadians(20),
            Cesium.Math.toRadians(-40),
            isPolygon ? 260 : 700,
          ),
        })
        return
      }
      const catId = catIdByEntityRef.current.get(entity.id)
      if (catId) {
        const cat = catListRef.current.find((item) => item.id === catId)
        if (!cat) return
        setInfoCard(null)
        onSelectRef.current(null)
        setSelectedCatId(catId)
        void viewer.flyTo(entity, {
          duration: 1.2,
          offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-35), 180),
        })
      }
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK)

    // Keep fullscreen button state in sync.
    const onFullscreenChange = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFullscreenChange)

    return () => {
      destroyed = true
      window.clearTimeout(safetyTimer)
      removeProgress()
      handler.destroy()
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      googleTilesetRef.current = null
      osmBuildingsRef.current = null
      osmLayerRef.current = null
      satelliteLayerRef.current = null
      featureDsRef.current = null
      catDsRef.current = null
      featureByEntityIdRef.current.clear()
      catIdByEntityRef.current.clear()
      catRuntimeRef.current.clear()
      viewerRef.current = null
      fitKeyRef.current = ''
      setReady(false)
      if (!viewer.isDestroyed()) viewer.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Rebuild feature entities when data, layer visibility or selection changes.
  useEffect(() => {
    if (!ready) return
    const ds = featureDsRef.current
    if (!ds) return
    ds.entities.removeAll()
    featureByEntityIdRef.current.clear()

    const visible = new Set(
      layers.filter((layer) => visibleLayers[layer.id] !== false).map((layer) => layer.id),
    )
    const selectedIndex = selected ? features.indexOf(selected) : -1

    const addEntity = (id: string, options: Cesium.Entity.ConstructorOptions, feature: GeoFeature) => {
      const entity = ds.entities.add({ ...options, id })
      featureByEntityIdRef.current.set(id, feature)
      return entity
    }

    const addPoint = (lon: number, lat: number, index: number, partKey: string, feature: GeoFeature, category: string, isSelected: boolean) => {
      if (!validLonLat(lon, lat)) return
      const baseColor = Cesium.Color.fromCssColorString(categoryColor(category))
      const name = feature.properties?.name ?? feature.properties?.title
      const labelText = typeof name === 'string' && name.trim() ? name.trim() : undefined
      addEntity(
        `feature-${index}-${partKey}`,
        {
          name: featureTitle(feature),
          position: Cesium.Cartesian3.fromDegrees(lon, lat),
          point: {
            pixelSize: isSelected ? 14 : 9,
            color: isSelected ? Cesium.Color.WHITE : baseColor,
            outlineColor: isSelected ? Cesium.Color.BLACK : Cesium.Color.WHITE,
            outlineWidth: 2,
            heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          label: labelText
            ? {
                text: labelText,
                font: '600 12px Inter, Segoe UI, sans-serif',
                fillColor: Cesium.Color.BLACK,
                outlineColor: Cesium.Color.WHITE,
                outlineWidth: 3,
                style: Cesium.LabelStyle.FILL_AND_OUTLINE,
                pixelOffset: new Cesium.Cartesian2(0, -20),
                heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
                distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 6000),
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
              }
            : undefined,
        },
        feature,
      )
    }

    const addPolygon = (outerRing: unknown, holes: unknown[], index: number, partKey: string, feature: GeoFeature, category: string, isSelected: boolean) => {
      const outer = ringToCartesians(outerRing)
      if (outer.length < 3) return
      const holeHierarchies = holes
        .map((hole) => ringToCartesians(hole))
        .filter((hole) => hole.length >= 3)
        .map((hole) => new Cesium.PolygonHierarchy(hole))
      const hierarchy = new Cesium.PolygonHierarchy(outer, holeHierarchies)
      const flat = FLAT_CATEGORIES.has(category.toLowerCase())
      const { height } = resolveFeatureHeight(feature)
      const baseColor = Cesium.Color.fromCssColorString(categoryColor(category))
      const outlineColor = isSelected ? Cesium.Color.BLACK : Cesium.Color.WHITE
      const polygon: Cesium.PolygonGraphics.ConstructorOptions = flat
        ? {
            hierarchy,
            height: 0,
            heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
            material: isSelected ? Cesium.Color.WHITE.withAlpha(0.75) : baseColor.withAlpha(0.35),
            outline: true,
            outlineColor,
          }
        : {
            hierarchy,
            height: 0,
            extrudedHeight: isSelected ? height * 1.25 : height,
            material: isSelected ? Cesium.Color.WHITE : baseColor.withAlpha(0.88),
            outline: true,
            outlineColor,
            outlineWidth: 1.5,
          }
      addEntity(
        `feature-${index}-${partKey}`,
        {
          name: featureTitle(feature),
          polygon,
        },
        feature,
      )
    }

    const addLine = (coords: unknown, index: number, partKey: string, feature: GeoFeature, category: string, isSelected: boolean) => {
      const positions = lineToCartesians(coords)
      if (positions.length < 2) return
      addEntity(
        `feature-${index}-${partKey}`,
        {
          name: featureTitle(feature),
          polyline: {
            positions,
            width: isSelected ? 6 : 3,
            material: isSelected
              ? Cesium.Color.WHITE
              : Cesium.Color.fromCssColorString(categoryColor(category)),
            clampToGround: true,
          },
        },
        feature,
      )
    }

    features.forEach((feature, index) => {
      const geometry = feature.geometry
      if (!geometry) return
      const category = categoryOf(feature)
      if (visible.size > 0 && !visible.has(category)) return
      const isSelected = index === selectedIndex
      const coords = geometry.coordinates

      if (geometry.type === 'Point' && isCoord(coords)) {
        addPoint(coords[0], coords[1], index, 'p0', feature, category, isSelected)
        return
      }
      if (geometry.type === 'MultiPoint' && Array.isArray(coords)) {
        coords.forEach((item, part) => {
          if (isCoord(item)) addPoint(item[0], item[1], index, `p${part}`, feature, category, isSelected)
        })
        return
      }
      if (geometry.type === 'LineString') {
        addLine(coords, index, 'l0', feature, category, isSelected)
        return
      }
      if (geometry.type === 'MultiLineString' && Array.isArray(coords)) {
        coords.forEach((line, part) => addLine(line, index, `l${part}`, feature, category, isSelected))
        return
      }
      if (geometry.type === 'Polygon' && Array.isArray(coords)) {
        addPolygon(coords[0], coords.slice(1), index, 'a0', feature, category, isSelected)
        return
      }
      if (geometry.type === 'MultiPolygon' && Array.isArray(coords)) {
        coords.forEach((polygon, part) => {
          if (!Array.isArray(polygon)) return
          addPolygon(polygon[0], polygon.slice(1), index, `a${part}`, feature, category, isSelected)
        })
      }
    })

    // Keep cat-derived features usable as buildings too, but hide them from building layer if needed.
    if (isBuildingFeature(features[0] ?? { type: 'Feature', geometry: null, properties: {} })) {
      // No-op; height handling already applied per polygon above.
    }
  }, [ready, features, layers, visibleLayers, selected])

  // Sync cat entities and trails without recreating the viewer.
  useEffect(() => {
    if (!ready) return
    const ds = catDsRef.current
    const viewer = viewerRef.current
    if (!ds || !viewer) return
    const now = performance.now()
    const activeEntityIds = new Set<string>()
    catIdByEntityRef.current.clear()
    catRuntimeRef.current.forEach((_runtime, id) => {
      if (!catList.some((cat) => cat.id === id)) catRuntimeRef.current.delete(id)
    })

    catList.forEach((cat) => {
      const entityId = `cat-${cat.id}`
      const trailId = `cat-trail-${cat.id}`
      activeEntityIds.add(entityId)
      activeEntityIds.add(trailId)
      catIdByEntityRef.current.set(entityId, cat.id)
      catIdByEntityRef.current.set(trailId, cat.id)

      const target = Cesium.Cartesian3.fromDegrees(cat.lon, cat.lat, 8)
      const isSelected = selectedCatId === cat.id
      let runtime = catRuntimeRef.current.get(cat.id)
      if (!runtime) {
        runtime = { entity: null, from: target, to: target, start: now }
        const runtimeRef = runtime
        runtime.entity = ds.entities.add({
          id: entityId,
          position: new Cesium.CallbackProperty(() => {
            const t = Math.min(1, Math.max(0, (performance.now() - runtimeRef.start) / 900))
            const ease = t * t * (3 - 2 * t)
            return Cesium.Cartesian3.lerp(runtimeRef.from, runtimeRef.to, ease, new Cesium.Cartesian3())
          }, false) as unknown as Cesium.PositionProperty,
          billboard: {
            image: CAT_ICON,
            width: 42,
            height: 42,
            verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
            heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
            scale: isSelected ? 1.25 : 1,
            color: catStatusColor(cat.status),
          },
          label: {
            text: cat.status === 'active' ? cat.name || cat.id : `${cat.name || cat.id} · ${cat.status}`,
            font: '600 12px Inter, Segoe UI, sans-serif',
            fillColor: Cesium.Color.BLACK,
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cesium.Cartesian2(0, -46),
            heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        })
        catRuntimeRef.current.set(cat.id, runtime)
      } else {
        const current = runtime.entity?.position?.getValue(Cesium.JulianDate.now()) as
          | Cesium.Cartesian3
          | undefined
        if (!Cesium.Cartesian3.equalsEpsilon(target, runtime.to, 0.01)) {
          runtime.from = current
            ? Cesium.Cartesian3.clone(current, new Cesium.Cartesian3())
            : runtime.to
          runtime.to = target
          runtime.start = now
        }
      }

      const entity = runtime.entity
      if (entity) {
        if (entity.billboard) {
          entity.billboard.scale = new Cesium.ConstantProperty(isSelected ? 1.25 : 1)
          entity.billboard.color = new Cesium.ConstantProperty(catStatusColor(cat.status))
        }
        if (entity.label) {
          entity.label.text = new Cesium.ConstantProperty(
            cat.status === 'active' ? cat.name || cat.id : `${cat.name || cat.id} · ${cat.status}`,
          )
          entity.label.show = new Cesium.ConstantProperty(catsOn)
        }
      }

      // Historical movement trail (only when real history points exist).
      const trail = trailPositions(cat)
      let trailEntity = ds.entities.getById(trailId)
      if (trail.length >= 2) {
        if (!trailEntity) {
          trailEntity = ds.entities.add({
            id: trailId,
            polyline: {
              positions: trail,
              width: 3,
              material: new Cesium.PolylineOutlineMaterialProperty({
                color: Cesium.Color.WHITE.withAlpha(0.9),
                outlineColor: Cesium.Color.BLACK,
                outlineWidth: 1.5,
              }),
              clampToGround: false,
            },
          })
        } else if (trailEntity.polyline) {
          trailEntity.polyline.positions = new Cesium.ConstantProperty(trail)
        }
        trailEntity.show = historyOn && catsOn
      } else if (trailEntity) {
        trailEntity.show = false
      }
    })

    const staleIds: string[] = []
    ds.entities.values.forEach((entity) => {
      if (entity.id && !activeEntityIds.has(entity.id)) staleIds.push(entity.id)
    })
    staleIds.forEach((id) => ds.entities.removeById(id))
    ds.show = catsOn
  }, [ready, catList, selectedCatId, catsOn, historyOn])

  // Switch between monochrome OSM imagery and satellite imagery.
  useEffect(() => {
    const osm = osmLayerRef.current
    const satellite = satelliteLayerRef.current
    if (osm) osm.show = !satelliteOn
    if (satellite) satellite.show = satelliteOn
  }, [satelliteOn])

  // Show or hide building layers (3D tiles and extruded GeoJSON buildings).
  useEffect(() => {
    const ds = featureDsRef.current
    if (ds) ds.show = buildingsOn
    if (googleTilesetRef.current) googleTilesetRef.current.show = buildingsOn
    if (osmBuildingsRef.current) osmBuildingsRef.current.show = buildingsOn
  }, [buildingsOn, ready])

  // Close the info card when the parent clears the selected feature.
  useEffect(() => {
    if (!selected) setInfoCard(null)
  }, [selected])

  // Clear cat selection when the cat is no longer in the data.
  useEffect(() => {
    if (selectedCatId && !catList.some((cat) => cat.id === selectedCatId)) {
      setSelectedCatId(null)
      setFollowCat(false)
    }
  }, [catList, selectedCatId])

  // Follow the selected cat with the camera when the follow mode is on.
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !ready) return
    if (!followCat || !selectedCatId) {
      if (!followCat) viewer.trackedEntity = undefined
      return
    }
    const runtime = catRuntimeRef.current.get(selectedCatId)
    if (!runtime?.entity) return
    void viewer.flyTo(runtime.entity, {
      duration: 1.2,
      offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-35), 160),
    })
  }, [followCat, selectedCatId, ready, catList])

  // Fit the camera when the feature data or center changes.
  useEffect(() => {
    if (!ready) return
    const viewer = viewerRef.current
    if (!viewer) return
    const bounds = geojsonBounds(features)
    const fitKey = `${bounds ? bounds.flat().join(',') : ''}|${center ? `${center.lat},${center.lon}` : ''}`
    if (fitKey === fitKeyRef.current) return
    fitKeyRef.current = fitKey
    flyToData(viewer, features, center, 1.4)
  }, [ready, features, center])

  // Zoom the camera in or out.
  const handleZoom = (direction: 1 | -1) => {
    const viewer = viewerRef.current
    if (!viewer) return
    const height = viewer.camera.positionCartographic.height
    if (direction === 1) viewer.camera.zoomIn(height * 0.3)
    else viewer.camera.zoomOut(height * 0.3)
  }

  // Reset the camera to fit the current data.
  const handleReset = () => {
    const viewer = viewerRef.current
    if (!viewer) return
    setFollowCat(false)
    flyToData(viewer, featuresRef.current, centerRef.current, 1.2)
  }

  // Toggle Cesium world terrain (requires a Cesium ion token).
  const handleTerrain = async () => {
    const viewer = viewerRef.current
    if (!viewer) return
    if (!hasIonToken) {
      setSceneError('Terrain needs a Cesium ion token. Set VITE_CESIUM_ION_TOKEN in the frontend .env file.')
      return
    }
    const next = !terrainOn
    setTerrainOn(next)
    try {
      const provider = next
        ? await Cesium.createWorldTerrainAsync()
        : new Cesium.EllipsoidTerrainProvider()
      const current = viewerRef.current
      if (!current || current.isDestroyed()) return
      current.scene.setTerrain(new Cesium.Terrain(Promise.resolve(provider)))
    } catch (error) {
      setTerrainOn(false)
      const message = error instanceof Error ? error.message : String(error)
      setSceneError(`Terrain is not available. ${message}`)
    }
  }

  // Toggle fullscreen on the map wrapper.
  const handleFullscreen = () => {
    const element = wrapperRef.current
    if (!element) return
    if (document.fullscreenElement) {
      void document.exitFullscreen()
    } else {
      void element.requestFullscreen().catch(() => undefined)
    }
  }

  // Clear selection from the info card and the parent feature state.
  const handleCloseInfo = () => {
    setInfoCard(null)
    setSelectedCatId(null)
    setFollowCat(false)
    onSelectRef.current(null)
  }

  const hasCats = catList.length > 0
  const loadingVisible = tilesLoading || tilesetLoading

  return (
    <div ref={wrapperRef} className="map-wrap map3d-wrap">
      <div ref={containerRef} className="map-canvas map3d-canvas" />

      <div className="map3d-badge">CESIUM 3D</div>

      <div className="map3d-toolbar" role="group" aria-label="3D map controls">
        <button type="button" onClick={() => handleZoom(1)} title="Zoom in" aria-label="Zoom in">
          +
        </button>
        <button type="button" onClick={() => handleZoom(-1)} title="Zoom out" aria-label="Zoom out">
          −
        </button>
        <button type="button" onClick={handleReset} title="Reset camera">
          Reset
        </button>
        <button
          type="button"
          className={terrainOn ? 'active' : ''}
          onClick={() => void handleTerrain()}
          title={hasIonToken ? 'Toggle terrain' : 'Set VITE_CESIUM_ION_TOKEN to enable terrain'}
          disabled={!hasIonToken}
        >
          Terrain
        </button>
        <button
          type="button"
          className={satelliteOn ? 'active' : ''}
          onClick={() => setSatelliteOn((value) => !value)}
          title="Toggle satellite imagery"
        >
          Satellite
        </button>
        <button
          type="button"
          className={buildingsOn ? 'active' : ''}
          onClick={() => setBuildingsOn((value) => !value)}
          title="Toggle buildings"
        >
          Buildings
        </button>
        <button
          type="button"
          className={catsOn ? 'active' : ''}
          onClick={() => setCatsOn((value) => !value)}
          disabled={!hasCats}
          title={hasCats ? 'Toggle cat tracking' : 'No cat tracking data supplied'}
        >
          Cats
        </button>
        <button
          type="button"
          className={followCat ? 'active' : ''}
          onClick={() => setFollowCat((value) => !value)}
          disabled={!selectedCat}
          title={selectedCat ? 'Follow selected cat' : 'Select a cat first'}
        >
          Follow cat
        </button>
        <button
          type="button"
          className={historyOn ? 'active' : ''}
          onClick={() => setHistoryOn((value) => !value)}
          disabled={!hasCats}
          title="Show cat movement history"
        >
          History
        </button>
        <button type="button" onClick={handleFullscreen} title="Fullscreen">
          {fullscreen ? 'Exit full' : 'Fullscreen'}
        </button>
      </div>

      {loadingVisible && <div className="map3d-loading">Loading 3D scene…</div>}

      {sceneError && (
        <div className="map3d-error" role="status">
          <span>{sceneError}</span>
          <button type="button" onClick={() => setSceneError(null)} aria-label="Dismiss message">
            ×
          </button>
        </div>
      )}

      {activeInfo && (
        <aside className="map3d-info" aria-label="Selected map item">
          <div className="map3d-info-head">
            <div>
              <h3>{activeInfo.title}</h3>
              <p>{activeInfo.subtitle}</p>
            </div>
            <button type="button" className="map3d-info-close" onClick={handleCloseInfo} aria-label="Close info">
              ×
            </button>
          </div>
          <dl className="map3d-info-list">
            {activeInfo.rows.map(([label, value]) => (
              <div key={label} className="map3d-info-row">
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {activeInfo.kind === 'cat' && selectedCat && (
            <p className="map3d-info-note">
              Tracking data is shown only from supplied records. Unavailable or inactive states are not simulated.
            </p>
          )}
        </aside>
      )}

      {features.length === 0 && catList.length === 0 && (
        <div className="map-hint">
          <p>No features yet. Send a request to build the 3D map.</p>
        </div>
      )}

      <div className="map3d-hint">Drag to rotate · Right-drag to tilt · Scroll to zoom</div>
    </div>
  )
}
