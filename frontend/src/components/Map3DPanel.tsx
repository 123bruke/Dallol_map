// Main 3D map panel with Three.js rendering
// Features: buildings with height variation, OSM tile ground, interactive controls, feature selection
import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { Center, GeoFeature, Layer } from '../types'
import { categoryColor, geojsonBounds } from '../utils'

interface Map3DPanelProps {
  features: GeoFeature[]
  layers: Layer[]
  visibleLayers: Record<string, boolean>
  center: Center | null
  selected: GeoFeature | null
  onSelect: (feature: GeoFeature | null) => void
}

// Default camera center (rough center of typical map area)
const DEFAULT_CENTER = { lat: 8.5417, lon: 39.2699 }

// Conversion constants: meters per degree latitude/longitude
const M_PER_LAT = 110540
const M_PER_LON = 111320
// Earth circumference in meters for tile zoom calculation
const EARTH_CIRCUMFERENCE = 40075016.686
const MAX_TILE_ZOOM = 18

// Scene view parameters for coordinate projection
interface SceneView {
  anchorLat: number
  anchorLon: number
  viewSpan: number
  unit: number
  project: (lon: number, lat: number) => { x: number; z: number }
}

type Coord = [number, number]

// Check if value is a coordinate pair [lon, lat]
function isCoord(value: unknown): value is Coord {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number'
  )
}

// Hash text to generate consistent numeric index from string
function hashText(text: string): number {
  let hash = 0
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0
  }
  return hash
}

// Compute view parameters based on features or center
function computeView(features: GeoFeature[], center: Center | null): SceneView {
  const bounds = geojsonBounds(features)
  let anchorLat = DEFAULT_CENTER.lat
  let anchorLon = DEFAULT_CENTER.lon
  let spanX = 0
  let spanZ = 0

  if (bounds) {
    const [[minLon, minLat], [maxLon, maxLat]] = bounds
    anchorLat = (minLat + maxLat) / 2
    anchorLon = (minLon + maxLon) / 2
    // Adjust longitude distance for latitude (cosine factor)
    const mPerLon = M_PER_LON * Math.cos((anchorLat * Math.PI) / 180)
    spanX = (maxLon - minLon) * mPerLon
    spanZ = (maxLat - minLat) * M_PER_LAT
  } else if (center) {
    anchorLat = center.lat
    anchorLon = center.lon
  }

  // Use the maximum span to determine appropriate zoom level
  const viewSpan = Math.max(spanX, spanZ, 700)
  // unit controls building size: larger span = larger unit = bigger buildings
  const unit = Math.max(35, Math.min(260, viewSpan * 0.028))
  const mPerLon = M_PER_LON * Math.cos((anchorLat * Math.PI) / 180)
  const project = (lon: number, lat: number) => ({
    x: (lon - anchorLon) * mPerLon,
    z: (anchorLat - lat) * M_PER_LAT,
  })
  return { anchorLat, anchorLon, viewSpan, unit, project }
}

// Dispose of THREE.js objects to free memory (geometries, materials)
function disposeObject(object: THREE.Object3D) {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh
    if (mesh.geometry) mesh.geometry.dispose()
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined
    const disposeMaterial = (item: THREE.Material) => {
      const map = (item as THREE.MeshStandardMaterial).map
      if (map) map.dispose()
      item.dispose()
    }
    if (Array.isArray(material)) material.forEach(disposeMaterial)
    else if (material) disposeMaterial(material)
  })
}

// Create a building material with color based on feature index
function createBuildingMaterial(index: number): THREE.MeshStandardMaterial {
  const colors = [
    '#2d2d2d', // dark gray
    '#3a3a3a',
    '#474747',
    '#555555',
    '#636363',
    '#717171', // light gray
  ]
  return new THREE.MeshStandardMaterial({
    color: colors[index % colors.length],
    roughness: 0.55,
    metalness: 0.12,
  })
}

// Create a 2D shape from ring points for building footprint
function createBuildingShape(ring: THREE.Vector2[]): THREE.Shape {
  const shape = new THREE.Shape()
  // Add the outer ring points to close the shape
  for (let i = 0; i < ring.length; i += 1) {
    const v = ring[i]
    const isClose = i === ring.length - 1
    if (isClose) {
      shape.lineTo(v.x, v.y)
    } else {
      shape.moveTo(v.x, v.y)
    }
  }
  return shape
}

// Extrude a 2D shape into 3D (top-down extrusion, then rotate)
function topDownExtrude(shape: THREE.Shape, depth: number): THREE.ExtrudeGeometry {
  const geometry = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false })
  // Rotate -90 degrees so extrusion goes upward from top-down shape
  geometry.rotateX(-Math.PI / 2)
  return geometry
}

// Get 3D positions for line points based on coordinates and height
function linePositions(coords: unknown, view: SceneView, y: number): THREE.Vector3[] {
  if (!Array.isArray(coords)) return []
  const points: THREE.Vector3[] = []
  for (const item of coords) {
    if (!isCoord(item)) continue
    const p = view.project(item[0], item[1])
    // Skip duplicate consecutive points
    if (points.length) {
      const prev = points[points.length - 1]
      if (Math.abs(prev.x - p.x) < 0.01 && Math.abs(prev.z - p.z) < 0.01) continue
    }
    points.push(new THREE.Vector3(p.x, y, p.z))
  }
  return points
}

// Add a pin marker at a feature location (for Point geometries)
function addPin(
  group: THREE.Group,
  p: { x: number; z: number },
  index: number,
  view: SceneView,
  color: string,
  isSelected: boolean
) {
  const u = view.unit
  // Selected pins are taller
  const height = u * (isSelected ? 3 : 2.2)
  const radius = u * (isSelected ? 0.4 : 0.3)
  // Black pins for 'other' category, colored otherwise
  const pinColor = color === 'other' ? '#000000' : color
  const material = new THREE.MeshStandardMaterial({
    color: pinColor,
    roughness: 0.55,
    metalness: 0.12,
  })
  const pin = new THREE.Group()
  pin.position.set(p.x, 0, p.z)
  pin.userData.featureIndex = index

  // Cone on top of pin
  const cone = new THREE.Mesh(
    new THREE.ConeGeometry(radius, height * 0.6, 18),
    material
  )
  cone.rotation.x = Math.PI // Flip cone to point upward
  cone.position.y = height * 0.6 / 2
  cone.castShadow = true
  cone.userData.featureIndex = index

  // Sphere head on top of cone
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(radius * 1.35, 18, 14),
    material
  )
  head.position.y = height * 0.6 + radius * 0.6
  head.castShadow = true
  head.userData.featureIndex = index

  // Base ring around bottom
  const base = new THREE.Mesh(
    new THREE.RingGeometry(radius * 1.1, radius * 1.4, 24),
    new THREE.MeshBasicMaterial({ color: '#000000', side: THREE.DoubleSide })
  )
  base.rotation.x = -Math.PI / 2
  base.position.y = 0.1
  base.castShadow = true

  pin.add(cone, head, base)

  // Add selection ring when feature is selected
  if (isSelected) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(radius * 2.2, radius * 2.9, 28),
      new THREE.MeshBasicMaterial({ color: '#000000', side: THREE.DoubleSide })
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.y = height + 0.2
    ring.userData.featureIndex = index
    pin.add(ring)
  }

  group.add(pin)
}

// Add a line (tube) between points for LineString/MultiLineString geometries
function addLine(
  group: THREE.Group,
  points: THREE.Vector3[],
  index: number,
  view: SceneView,
  color: string,
  isSelected: boolean,
  materialCache: Map<string, THREE.MeshStandardMaterial>
) {
  if (points.length < 2) return // Need at least 2 points for a line
  // Use straight line for 2 points, curve for more
  const curve =
    points.length === 2
      ? new THREE.LineCurve3(points[0], points[1])
      : new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.12)
  // Selected lines are thicker
  const radius = view.unit * (isSelected ? 0.22 : 0.13)
  const segments = Math.min(240, Math.max(24, points.length * 6))
  const geometry = new THREE.TubeGeometry(curve, segments, radius, 8, false)
  // Choose material color based on selection state
  const key = `${isSelected ? '#000000' : color}`
  let material = materialCache.get(key)
  if (!material) {
    material = new THREE.MeshStandardMaterial({
      color: isSelected ? '#000000' : color,
      roughness: 0.5,
      metalness: 0.1,
    })
    materialCache.set(key, material)
  }
  const mesh = new THREE.Mesh(geometry, material)
  mesh.castShadow = true
  mesh.receiveShadow = true
  mesh.userData.featureIndex = index
  group.add(mesh)
}

// Add a polygon (building) with height extrusion and optional holes
function addPolygon(
  group: THREE.Group,
  ring: unknown,
  holes: unknown[],
  index: number,
  view: SceneView,
  color: string,
  isSelected: boolean
) {
  if (!Array.isArray(ring)) return
  // Convert ring coordinates to THREE.Vector2 points (top-down projection)
  const threeRing: THREE.Vector2[] = []
  for (const item of ring) {
    if (!isCoord(item)) continue
    const p = view.project(item[0], item[1])
    threeRing.push(new THREE.Vector2(p.x, -p.z)) // Negate z for Three.js coordinate system
  }
  if (threeRing.length < 3) return // Need at least 3 points for a polygon
  const shape = createBuildingShape(threeRing)

  // Process holes (inner cutouts) from polygon metadata
  for (const holeRing of holes) {
    if (!Array.isArray(holeRing)) continue
    const holeCoords: THREE.Vector2[] = []
    for (const item of holeRing) {
      if (!isCoord(item)) continue
      const p = view.project(item[0], item[1])
      holeCoords.push(new THREE.Vector2(p.x, -p.z))
    }
    if (holeCoords.length >= 3) {
      // Create a Path object for the hole and add to shape
      const holePath = new THREE.Path(holeCoords)
      shape.holes.push(holePath)
    }
  }

  // Height variation: buildings vary in height based on feature index
  // Formula: 0.85 to 1.6 times the base unit, creating diverse skyline
  const variation = 0.85 + (hashText(String(index)) % 5) * 0.15 // 0.85 to 1.6
  const height = view.unit * variation * (isSelected ? 2.5 : 1.5)

  // Use category color if available, otherwise use index-based material
  const materialColor = color !== 'other' && color.length > 0 ? color : undefined
  const material = materialColor
    ? new THREE.MeshStandardMaterial({
        color: materialColor,
        roughness: 0.55,
        metalness: 0.12,
      })
    : createBuildingMaterial(index)
  const geometry = topDownExtrude(shape, height)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.y = height / 2 // Center mesh on ground
  mesh.castShadow = true
  mesh.receiveShadow = true
  mesh.userData.featureIndex = index

  // Add edge outlines around the building
  const edgeColor = isSelected ? '#000000' : '#ffffff'
  const edgeMaterial = new THREE.LineBasicMaterial({
    color: edgeColor,
    transparent: true,
    opacity: isSelected ? 1 : 0.8,
  })
  // EdGeometry extracts wireframe from the mesh geometry
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), edgeMaterial)
  edges.userData.featureIndex = index
  edges.raycast = () => undefined // Disable raycasting on edges
  mesh.add(edges) // Edges are child of mesh

  group.add(mesh)
}

// Build all feature meshes (buildings, pins, lines) into a scene group
function buildFeatures(
  features: GeoFeature[],
  layers: Layer[],
  visibleLayers: Record<string, boolean>,
  selected: GeoFeature | null,
  view: SceneView
): THREE.Group {
  const root = new THREE.Group()
  // Determine which layers are visible
  const visible = new Set(
    layers.filter((layer) => visibleLayers[layer.id] !== false).map((layer) => layer.id)
  )
  const selectedIndex = selected ? features.indexOf(selected) : -1
  const materialCache = new Map<string, THREE.MeshStandardMaterial>() // Cache line materials

  features.forEach((feature, index) => {
    const category = String(feature.properties?.category ?? 'other')
    // Skip features in hidden layers
    if (visible.size > 0 && !visible.has(category)) return
    const geometry = feature.geometry
    if (!geometry) return
    const color = categoryColor(category)
    const isSelected = index === selectedIndex
    const coords = geometry.coordinates

    // Handle different geometry types
    if (geometry.type === 'Point' && isCoord(coords)) {
      addPin(root, view.project(coords[0], coords[1]), index, view, color, isSelected)
      return
    }

    if (geometry.type === 'MultiPoint' && Array.isArray(coords)) {
      coords.forEach((item) => {
        if (isCoord(item)) addPin(root, view.project(item[0], item[1]), index, view, color, isSelected)
      })
      return
    }

    if (geometry.type === 'LineString') {
      addLine(
        root,
        linePositions(coords, view, view.unit * 0.15),
        index,
        view,
        color,
        isSelected,
        materialCache
      )
      return
    }

    if (geometry.type === 'MultiLineString' && Array.isArray(coords)) {
      coords.forEach((line) => {
        addLine(
          root,
          linePositions(line, view, view.unit * 0.15),
          index,
          view,
          color,
          isSelected,
          materialCache
        )
      })
      return
    }

    if (geometry.type === 'Polygon' && Array.isArray(coords)) {
      addPolygon(root, coords[0], coords.slice(1), index, view, color, isSelected)
      return
    }

    if (geometry.type === 'MultiPolygon' && Array.isArray(coords)) {
      coords.forEach((polygon) => {
        if (!Array.isArray(polygon)) return
        addPolygon(root, polygon[0], polygon.slice(1), index, view, color, isSelected)
      })
    }
  })

  return root
}

// Build grayscale OSM tile ground base
function buildGround(view: SceneView, renderer: THREE.WebGLRenderer, isCurrent: () => boolean): THREE.Group {
  const group = new THREE.Group()
  group.userData.ownsTextures = true

  // Base plane - light gray color
  const baseSize = view.viewSpan * 6
  const base = new THREE.Mesh(
    new THREE.PlaneGeometry(baseSize, baseSize),
    new THREE.MeshStandardMaterial({ color: '#f5f5f5', roughness: 0.9, metalness: 0 })
  )
  base.rotation.x = -Math.PI / 2 // Lay flat on ground
  base.position.y = -2 // Slightly below origin
  base.receiveShadow = true
  group.add(base)

  // Grid helper for scale reference
  const grid = new THREE.GridHelper(view.viewSpan * 4, 40, '#e0e0e0', '#f0f0f0')
  grid.position.y = -1.9
  grid.material.opacity = 0.6
  grid.material.transparent = true
  group.add(grid)

  // Load 3x3 grid of OSM tiles for grayscale ground base
  const cosLat = Math.cos((view.anchorLat * Math.PI) / 180)
  const targetTileSpan = view.viewSpan * 0.8
  // Calculate zoom level based on view span and latitude
  const zoom = Math.max(
    3,
    Math.min(MAX_TILE_ZOOM, Math.floor(Math.log2((EARTH_CIRCUMFERENCE * cosLat) / targetTileSpan)))
  )
  const tiles = 2 ** zoom // Total tiles at this zoom level
  // Calculate tile position in the grid
  const tileX = Math.floor(((view.anchorLon + 180) / 360) * tiles)
  const latRad = (view.anchorLat * Math.PI) / 180
  const tileY = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * tiles
  )

  const GRID = 3 // 3x3 tile grid
  const canvasSize = 256 * GRID
  const canvas = document.createElement('canvas')
  canvas.width = canvasSize
  canvas.height = canvasSize
  const ctx = canvas.getContext('2d')

  // Compute geographic bounds of the tile grid
  const west = ((tileX - 1) / tiles) * 360 - 180
  const leftTile = tileX - 1
  const topTile = tileY - 1
  const east = ((tileX - 1 + GRID) / tiles) * 360 - 180
  // Convert Web Mercator y-coordinate to latitude
  const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * topTile) / tiles))) * 180) / Math.PI
  const south = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (topTile + GRID)) / tiles))) * 180) / Math.PI

  const xw = view.project(west, view.anchorLat).x
  const xe = view.project(east, view.anchorLat).x
  const zn = view.project(view.anchorLon, north).z
  const zs = view.project(view.anchorLon, south).z

  if (ctx) {
    let pending = GRID * GRID // Total tiles to load
    let loaded = 0
    let added = false
    const finish = () => {
      pending -= 1
      if (pending > 0) return // Still waiting for more tiles
      if (added || loaded === 0 || !isCurrent()) return // Skip if view changed
      added = true
      const texture = new THREE.CanvasTexture(canvas)
      texture.colorSpace = THREE.SRGBColorSpace
      texture.anisotropy = renderer.capabilities.getMaxAnisotropy()
      const width = Math.abs(xe - xw)
      const depth = Math.abs(zs - zn)
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(width, depth),
        new THREE.MeshStandardMaterial({ map: texture, roughness: 1, metalness: 0 })
      )
      plane.rotation.x = -Math.PI / 2
      plane.position.set((xw + xe) / 2, -1, (zn + zs) / 2)
      plane.receiveShadow = true
      group.add(plane)
    }

    for (let row = 0; row < GRID; row += 1) {
      for (let col = 0; col < GRID; col += 1) {
        const image = new Image()
        image.crossOrigin = 'anonymous'
        image.onload = () => {
          if (isCurrent() && !added) {
            // Apply grayscale filter with contrast enhancement
            ctx.filter = 'grayscale(1) contrast(1.08)'
            ctx.drawImage(image, col * 256, row * 256, 256, 256)
            loaded += 1
          }
          finish()
        }
        image.onerror = finish // Stop if tile fails to load
        // OSM tile URL format: {z}/{x}/{y}.png
        image.src = `https://tile.openstreetmap.org/${zoom}/${leftTile + col}/${topTile + row}.png`
      }
    }
  }

  return group
}

// Main Map3DPanel component
export default function Map3DPanel({
  features,
  layers,
  visibleLayers,
  center,
  selected,
  onSelect,
}: Map3DPanelProps) {
  const mountRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const sunRef = useRef<THREE.DirectionalLight | null>(null)
  const featureGroupRef = useRef<THREE.Group | null>(null)
  const groundGroupRef = useRef<THREE.Group | null>(null)
  const groundKeyRef = useRef('')
  const fitKeyRef = useRef('')
  const groundTokenRef = useRef(0)
  const onSelectRef = useRef(onSelect)
  const featuresRef = useRef(features)
  onSelectRef.current = onSelect
  featuresRef.current = features

  useEffect(() => {
    const mount = mountRef.current
    if (!mount) return

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#f2f2f2') // Light gray background

    const camera = new THREE.PerspectiveCamera(55, 1, 1, 100000)
    // Position camera for good overview view
    camera.position.set(2000, 2200, 2200)

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true
    // Use PCF soft shadows for depth perception
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    mount.appendChild(renderer.domElement)

    // Hemisphere light for ambient fill
    const hemi = new THREE.HemisphereLight(0xffffff, 0xb8b8b8, 1.2)
    scene.add(hemi)

    // Sun light for directional shading and shadows
    const sun = new THREE.DirectionalLight(0xffffff, 2.6)
    sun.position.set(1000, 2600, 1200)
    sun.castShadow = true
    // Configure shadow map quality and bias
    sun.shadow.mapSize.set(2048, 2048)
    sun.shadow.bias = -0.0008
    sun.shadow.radius = 4
    scene.add(sun)
    scene.add(sun.target) // Make light affect both sides

    const controls = new OrbitControls(camera, renderer.domElement)
    // Enable damping for smooth inertial movement
    controls.enableDamping = true
    controls.dampingFactor = 0.09
    // Limit vertical rotation (keep camera above ground)
    controls.maxPolarAngle = Math.PI / 2 - 0.04
    controls.minPolarAngle = 0.12
    controls.screenSpacePanning = false

    rendererRef.current = renderer
    sceneRef.current = scene
    cameraRef.current = camera
    controlsRef.current = controls
    sunRef.current = sun

    // Handle window resize
    const resize = () => {
      const width = mount.clientWidth || 1
      const height = mount.clientHeight || 1
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderer.setSize(width, height, false)
    }
    resize()
    const resizeObserver = new ResizeObserver(resize)
    resizeObserver.observe(mount)

    // Set up raycasting for feature click selection
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    let downX = 0
    let downY = 0

    // Pick feature at click coordinates
    const pick = (event: PointerEvent): GeoFeature | null => {
      const group = featureGroupRef.current
      if (!group) return null
      const rect = renderer.domElement.getBoundingClientRect()
      // Normalize cursor to [-1, 1] range
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const hits = raycaster.intersectObjects(group.children, true)
      const current = featuresRef.current
      // Walk up the object hierarchy to find feature index
      for (const hit of hits) {
        let node: THREE.Object3D | null = hit.object
        while (node) {
          const index = node.userData?.featureIndex
          if (typeof index === 'number' && current[index]) return current[index]
          node = node.parent
        }
      }
      return null
    }

    // Mouse down tracking for drag detection
    const handleDown = (event: PointerEvent) => {
      downX = event.clientX
      downY = event.clientY
    }
    // Handle click (short press = selection)
    const handleUp = (event: PointerEvent) => {
      if (event.button !== 0) return // Only left clicks
      // Ignore if drag distance > 6px (treated as drag, not click)
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > 6) return
      onSelectRef.current(pick(event))
    }
    // Change cursor on hover
    const handleMove = (event: PointerEvent) => {
      renderer.domElement.style.cursor = pick(event) ? 'pointer' : 'grab'
    }

    renderer.domElement.addEventListener('pointerdown', handleDown)
    renderer.domElement.addEventListener('pointerup', handleUp)
    renderer.domElement.addEventListener('pointermove', handleMove)

    let frame = 0
    const loop = () => {
      controls.update() // Update orbit damping
      renderer.render(scene, camera)
      frame = window.requestAnimationFrame(loop)
    }
    frame = window.requestAnimationFrame(loop)

    return () => {
      window.cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      renderer.domElement.removeEventListener('pointerdown', handleDown)
      renderer.domElement.removeEventListener('pointerup', handleUp)
      renderer.domElement.removeEventListener('pointermove', handleMove)
      controls.dispose()
      if (featureGroupRef.current) {
        disposeObject(featureGroupRef.current)
        scene.remove(featureGroupRef.current)
        featureGroupRef.current = null
      }
      if (groundGroupRef.current) {
        disposeObject(groundGroupRef.current)
        scene.remove(groundGroupRef.current)
        groundGroupRef.current = null
      }
      renderer.dispose()
      if (renderer.domElement.parentElement === mount) mount.removeChild(renderer.domElement)
      rendererRef.current = null
      sceneRef.current = null
      cameraRef.current = null
      controlsRef.current = null
      sunRef.current = null
      groundKeyRef.current = ''
      fitKeyRef.current = ''
    }
  }, [])

  useEffect(() => {
    const scene = sceneRef.current
    const camera = cameraRef.current
    const controls = controlsRef.current
    const renderer = rendererRef.current
    const sun = sunRef.current
    if (!scene || !camera || !controls || !renderer || !sun) return

    const view = computeView(features, center)

    // Rebuild feature meshes when data changes
    if (featureGroupRef.current) {
      disposeObject(featureGroupRef.current)
      scene.remove(featureGroupRef.current)
    }
    const featureGroup = buildFeatures(features, layers, visibleLayers, selected, view)
    scene.add(featureGroup)
    featureGroupRef.current = featureGroup

    // Rebuild grayscale tile ground when view area changes
    const groundKey = `${view.anchorLat.toFixed(5)}|${view.anchorLon.toFixed(5)}|${Math.round(view.viewSpan)}`
    if (groundKey !== groundKeyRef.current) {
      groundKeyRef.current = groundKey
      groundTokenRef.current += 1
      const token = groundTokenRef.current
      if (groundGroupRef.current) {
        disposeObject(groundGroupRef.current)
        scene.remove(groundGroupRef.current)
      }
      const ground = buildGround(view, renderer, () => groundTokenRef.current === token)
      scene.add(ground)
      groundGroupRef.current = ground
    }

    // Fit camera to data bounds when features change
    const bounds = geojsonBounds(features)
    const fitKey = `${bounds ? bounds.flat().join(',') : ''}|${center ? `${center.lat},${center.lon}` : ''}`
    if (fitKey !== fitKeyRef.current) {
      fitKeyRef.current = fitKey
      const span = view.viewSpan
      // Position camera for optimal view of all features
      camera.position.set(span * 0.9, span * 1.2, span * 1.1)
      camera.near = Math.max(1, span * 0.003)
      camera.far = Math.max(50000, span * 80)
      camera.updateProjectionMatrix()
      controls.target.set(0, 0, 0)
      controls.minDistance = span * 0.15
      controls.maxDistance = span * 12
      controls.update()

      // Update sun position and shadow camera to match new view
      sun.position.set(span * 0.6, span * 1.5, span * 0.8)
      sun.target.position.set(0, 0, 0)
      sun.target.updateMatrixWorld()
      const shadowExtent = span * 2
      sun.shadow.camera.left = -shadowExtent
      sun.shadow.camera.right = shadowExtent
      sun.shadow.camera.top = shadowExtent
      sun.shadow.camera.bottom = -shadowExtent
      sun.shadow.camera.near = 1
      sun.shadow.camera.far = span * 12
      sun.shadow.camera.updateProjectionMatrix()
    }
  }, [features, layers, visibleLayers, center, selected])

  return (
    <div className="map-wrap map3d-wrap">
      <div ref={mountRef} className="map-canvas map3d-canvas" />
      <div className="map3d-badge">3D</div>
      <div className="map3d-hint">Drag to rotate · Scroll to zoom · Right-drag to pan</div>
      {features.length === 0 && (
        <div className="map-hint">
          <p>No features yet. Send a request to build the 3D map.</p>
        </div>
      )}
    </div>
  )
}