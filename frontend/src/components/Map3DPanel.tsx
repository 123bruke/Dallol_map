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

const DEFAULT_CENTER = { lat: 8.5417, lon: 39.2699 }
const M_PER_LAT = 110540
const M_PER_LON = 111320
const EARTH_CIRCUMFERENCE = 40075016.686
const MAX_TILE_ZOOM = 18

interface SceneView {
  anchorLat: number
  anchorLon: number
  viewSpan: number
  unit: number
  project: (lon: number, lat: number) => { x: number; z: number }
}

type Coord = [number, number]

function isCoord(value: unknown): value is Coord {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number'
  )
}

function hashText(text: string): number {
  let hash = 0
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0
  }
  return hash
}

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
    const mPerLon = M_PER_LON * Math.cos((anchorLat * Math.PI) / 180)
    spanX = (maxLon - minLon) * mPerLon
    spanZ = (maxLat - minLat) * M_PER_LAT
  } else if (center) {
    anchorLat = center.lat
    anchorLon = center.lon
  }

  const viewSpan = Math.max(spanX, spanZ, 700)
  // Use viewSpan to determine tile zoom for ground; unit based on span
  const unit = Math.max(35, Math.min(260, viewSpan * 0.028))
  const mPerLon = M_PER_LON * Math.cos((anchorLat * Math.PI) / 180)
  const project = (lon: number, lat: number) => ({
    x: (lon - anchorLon) * mPerLon,
    z: (anchorLat - lat) * M_PER_LAT,
  })
  return { anchorLat, anchorLon, viewSpan, unit, project }
}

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

function createBuildingMaterial(index: number): THREE.MeshStandardMaterial {
  const colors = [
    '#2d2d2d',
    '#3a3a3a',
    '#474747',
    '#555555',
    '#636363',
    '#717171',
  ]
  return new THREE.MeshStandardMaterial({
    color: colors[index % colors.length],
    roughness: 0.55,
    metalness: 0.12,
  })
}

// Create a building shape with window cutouts using rect operations
function createBuildingShape(ring: THREE.Vector2[]): THREE.Shape {
  // Start with the outer ring
  const shape = new THREE.Shape()

  // Add the outer ring points
  for (let i = 0; i < ring.length; i += 1) {
    const v = ring[i]
    const isClose = i === ring.length - 1
    if (isClose) {
      shape.lineTo(v.x, v.y)
    } else {
      shape.moveTo(v.x, v.y)
    }
  }

  // Add window cutouts: cut rectangles along the shape edges
  // Only if shape has enough points
  if (ring.length > 8) {
    // Approximate center
    let sumX = 0,
      sumZ = 0
    for (const v of ring) {
      sumX += v.x
      sumZ += v.y // Vector2.y stores the Z coordinate
    }
    const centerX = sumX / ring.length
    const centerZ = sumZ / ring.length

    // Grid size based on shape width
    const width = Math.max(1, ring[ring.length - 1].x - ring[0].x)
    const height = Math.max(1, ring[ring.length - 1].y - ring[0].y)
    const gridSize = Math.max(2, Math.floor(Math.sqrt(ring.length / 4)))

    const cellW = width / gridSize
    const cellH = height / gridSize
    const windowW = Math.max(0.3, cellW * 0.2)
    const windowH = Math.max(0.3, cellH * 0.2)

    for (let gx = 0; gx < gridSize; gx++) {
      for (let gz = 0; gz < gridSize; gz++) {
        const wx = centerX - width / 2 + (gx + 0.5) * cellW
        const wz = centerZ - height / 2 + (gz + 0.5) * cellH
        // Cut a rectangle: move to bottom-left, lineTo each corner
        shape.moveTo(wx - windowW / 2, wz - windowH / 2)
        shape.lineTo(wx + windowW / 2, wz - windowH / 2)
        shape.lineTo(wx + windowW / 2, wz + windowH / 2)
        shape.lineTo(wx - windowW / 2, wz + windowH / 2)
        shape.lineTo(wx - windowW / 2, wz - windowH / 2) // close the cutout path
      }
    }
  }

  return shape
}

function topDownExtrude(shape: THREE.Shape, depth: number): THREE.ExtrudeGeometry {
  const geometry = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false })
  geometry.rotateX(-Math.PI / 2)
  return geometry
}

function linePositions(coords: unknown, view: SceneView, y: number): THREE.Vector3[] {
  if (!Array.isArray(coords)) return []
  const points: THREE.Vector3[] = []
  for (const item of coords) {
    if (!isCoord(item)) continue
    const p = view.project(item[0], item[1])
    if (points.length) {
      const prev = points[points.length - 1]
      if (Math.abs(prev.x - p.x) < 0.01 && Math.abs(prev.z - p.z) < 0.01) continue
    }
    points.push(new THREE.Vector3(p.x, y, p.z))
  }
  return points
}

function addPin(
  group: THREE.Group,
  p: { x: number; z: number },
  index: number,
  view: SceneView,
  color: string,
  isSelected: boolean
) {
  const u = view.unit
  const height = u * (isSelected ? 3 : 2.2)
  const radius = u * (isSelected ? 0.4 : 0.3)
  const pinColor = color === 'other' ? '#000000' : color
  const material = new THREE.MeshStandardMaterial({
    color: pinColor,
    roughness: 0.55,
    metalness: 0.12,
  })
  const pin = new THREE.Group()
  pin.position.set(p.x, 0, p.z)
  pin.userData.featureIndex = index

  // Cone on top
  const cone = new THREE.Mesh(new THREE.ConeGeometry(radius, height * 0.6, 18), material)
  cone.rotation.x = Math.PI
  cone.position.y = height * 0.6 / 2
  cone.castShadow = true
  cone.userData.featureIndex = index

  // Sphere head
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(radius * 1.35, 18, 14),
    material
  )
  head.position.y = height * 0.6 + radius * 0.6
  head.castShadow = true
  head.userData.featureIndex = index

  // Base ring
  const base = new THREE.Mesh(
    new THREE.RingGeometry(radius * 1.1, radius * 1.4, 24),
    new THREE.MeshBasicMaterial({ color: '#000000', side: THREE.DoubleSide })
  )
  base.rotation.x = -Math.PI / 2
  base.position.y = 0.1
  base.castShadow = true

  pin.add(cone, head, base)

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

function addLine(
  group: THREE.Group,
  points: THREE.Vector3[],
  index: number,
  view: SceneView,
  color: string,
  isSelected: boolean,
  materialCache: Map<string, THREE.MeshStandardMaterial>
) {
  if (points.length < 2) return
  const curve =
    points.length === 2
      ? new THREE.LineCurve3(points[0], points[1])
      : new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.12)
  const radius = view.unit * (isSelected ? 0.22 : 0.13)
  const segments = Math.min(240, Math.max(24, points.length * 6))
  const geometry = new THREE.TubeGeometry(curve, segments, radius, 8, false)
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
  // Create shape with window cutouts
  const threeRing: THREE.Vector2[] = []
  for (const item of ring) {
    if (!isCoord(item)) continue
    const p = view.project(item[0], item[1])
    threeRing.push(new THREE.Vector2(p.x, -p.z))
  }
  if (threeRing.length < 3) return
  const shape = createBuildingShape(threeRing)

  // Holes: convert Vector2[] to Path points
  for (const holeRing of holes) {
    if (!Array.isArray(holeRing)) continue
    const holeCoords: THREE.Vector2[] = []
    for (const item of holeRing) {
      if (!isCoord(item)) continue
      const p = view.project(item[0], item[1])
      holeCoords.push(new THREE.Vector2(p.x, -p.z))
    }
    if (holeCoords.length >= 3) {
      // Create a Path from the hole coordinates
      const holePath = new THREE.Path(holeCoords)
      shape.holes.push(holePath)
    }
  }

  // Height variation based on feature index for diverse building heights
  const variation = 0.85 + (hashText(String(index)) % 5) * 0.15 // 0.85 to 1.6
  const height = view.unit * variation * (isSelected ? 2.5 : 1.5)

  // Use the category color for the building material if available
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
  mesh.position.y = height / 2
  mesh.castShadow = true
  mesh.receiveShadow = true
  mesh.userData.featureIndex = index

  // Edge outlines
  const edgeColor = isSelected ? '#000000' : '#ffffff'
  const edgeMaterial = new THREE.LineBasicMaterial({
    color: edgeColor,
    transparent: true,
    opacity: isSelected ? 1 : 0.8,
  })
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), edgeMaterial)
  edges.userData.featureIndex = index
  edges.raycast = () => undefined
  mesh.add(edges)

  group.add(mesh)
}

function buildFeatures(
  features: GeoFeature[],
  layers: Layer[],
  visibleLayers: Record<string, boolean>,
  selected: GeoFeature | null,
  view: SceneView
): THREE.Group {
  const root = new THREE.Group()
  const visible = new Set(
    layers.filter((layer) => visibleLayers[layer.id] !== false).map((layer) => layer.id)
  )
  const selectedIndex = selected ? features.indexOf(selected) : -1
  const materialCache = new Map<string, THREE.MeshStandardMaterial>()

  features.forEach((feature, index) => {
    const category = String(feature.properties?.category ?? 'other')
    if (visible.size > 0 && !visible.has(category)) return
    const geometry = feature.geometry
    if (!geometry) return
    const color = categoryColor(category)
    const isSelected = index === selectedIndex
    const coords = geometry.coordinates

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

function buildGround(view: SceneView, renderer: THREE.WebGLRenderer, isCurrent: () => boolean): THREE.Group {
  const group = new THREE.Group()
  group.userData.ownsTextures = true

  // Base plane - darker grayscale
  const baseSize = view.viewSpan * 6
  const base = new THREE.Mesh(
    new THREE.PlaneGeometry(baseSize, baseSize),
    new THREE.MeshStandardMaterial({ color: '#f5f5f5', roughness: 0.9, metalness: 0 })
  )
  base.rotation.x = -Math.PI / 2
  base.position.y = -2
  base.receiveShadow = true
  group.add(base)

  // Grid helper
  const grid = new THREE.GridHelper(view.viewSpan * 4, 40, '#e0e0e0', '#f0f0f0')
  grid.position.y = -1.9
  grid.material.opacity = 0.6
  grid.material.transparent = true
  group.add(grid)

  // Load 3x3 grid of OSM tiles for grayscale ground
  const cosLat = Math.cos((view.anchorLat * Math.PI) / 180)
  const targetTileSpan = view.viewSpan * 0.8
  const zoom = Math.max(
    3,
    Math.min(MAX_TILE_ZOOM, Math.floor(Math.log2((EARTH_CIRCUMFERENCE * cosLat) / targetTileSpan)))
  )
  const tiles = 2 ** zoom
  const tileX = Math.floor(((view.anchorLon + 180) / 360) * tiles)
  const latRad = (view.anchorLat * Math.PI) / 180
  const tileY = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * tiles
  )

  const GRID = 3
  const canvasSize = 256 * GRID
  const canvas = document.createElement('canvas')
  canvas.width = canvasSize
  canvas.height = canvasSize
  const ctx = canvas.getContext('2d')

  // Compute west longitude from tileX
  const west = ((tileX - 1) / tiles) * 360 - 180
  const leftTile = tileX - 1
  const topTile = tileY - 1
  const east = ((tileX - 1 + GRID) / tiles) * 360 - 180
  const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * topTile) / tiles))) * 180) / Math.PI
  const south = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (topTile + GRID)) / tiles))) * 180) / Math.PI

  const xw = view.project(west, view.anchorLat).x
  const xe = view.project(east, view.anchorLat).x
  const zn = view.project(view.anchorLon, north).z
  const zs = view.project(view.anchorLon, south).z

  if (ctx) {
    let pending = GRID * GRID
    let loaded = 0
    let added = false
    const finish = () => {
      pending -= 1
      if (pending > 0) return
      if (added || loaded === 0 || !isCurrent()) return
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
            ctx.filter = 'grayscale(1) contrast(1.08)'
            ctx.drawImage(image, col * 256, row * 256, 256, 256)
            loaded += 1
          }
          finish()
        }
        image.onerror = finish
        image.src = `https://tile.openstreetmap.org/${zoom}/${leftTile + col}/${topTile + row}.png`
      }
    }
  }

  return group
}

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
    scene.background = new THREE.Color('#f2f2f2')

    const camera = new THREE.PerspectiveCamera(55, 1, 1, 100000)
    camera.position.set(2000, 2200, 2200)

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    mount.appendChild(renderer.domElement)

    // Hemi light
    const hemi = new THREE.HemisphereLight(0xffffff, 0xb8b8b8, 1.2)
    scene.add(hemi)

    // Sun light
    const sun = new THREE.DirectionalLight(0xffffff, 2.6)
    sun.position.set(1000, 2600, 1200)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    sun.shadow.bias = -0.0008
    sun.shadow.radius = 4
    scene.add(sun)
    scene.add(sun.target)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.09
    controls.maxPolarAngle = Math.PI / 2 - 0.04
    controls.minPolarAngle = 0.12
    controls.screenSpacePanning = false

    rendererRef.current = renderer
    sceneRef.current = scene
    cameraRef.current = camera
    controlsRef.current = controls
    sunRef.current = sun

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

    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    let downX = 0
    let downY = 0

    const pick = (event: PointerEvent): GeoFeature | null => {
      const group = featureGroupRef.current
      if (!group) return null
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const hits = raycaster.intersectObjects(group.children, true)
      const current = featuresRef.current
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

    const handleDown = (event: PointerEvent) => {
      downX = event.clientX
      downY = event.clientY
    }
    const handleUp = (event: PointerEvent) => {
      if (event.button !== 0) return
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > 6) return
      onSelectRef.current(pick(event))
    }
    const handleMove = (event: PointerEvent) => {
      renderer.domElement.style.cursor = pick(event) ? 'pointer' : 'grab'
    }

    renderer.domElement.addEventListener('pointerdown', handleDown)
    renderer.domElement.addEventListener('pointerup', handleUp)
    renderer.domElement.addEventListener('pointermove', handleMove)

    let frame = 0
    const loop = () => {
      controls.update()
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

    // Rebuild feature meshes
    if (featureGroupRef.current) {
      disposeObject(featureGroupRef.current)
      scene.remove(featureGroupRef.current)
    }
    const featureGroup = buildFeatures(features, layers, visibleLayers, selected, view)
    scene.add(featureGroup)
    featureGroupRef.current = featureGroup

    // Rebuild grayscale tile ground only when view area changes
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

    // Fit camera when data bounds change
    const bounds = geojsonBounds(features)
    const fitKey = `${bounds ? bounds.flat().join(',') : ''}|${center ? `${center.lat},${center.lon}` : ''}`
    if (fitKey !== fitKeyRef.current) {
      fitKeyRef.current = fitKey
      const span = view.viewSpan
      camera.position.set(span * 0.9, span * 1.2, span * 1.1)
      camera.near = Math.max(1, span * 0.003)
      camera.far = Math.max(50000, span * 80)
      camera.updateProjectionMatrix()
      controls.target.set(0, 0, 0)
      controls.minDistance = span * 0.15
      controls.maxDistance = span * 12
      controls.update()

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