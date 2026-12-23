// Utility functions for the Dallol map application

import type { GeoFeature } from './types'

// Monochrome shades to keep the UI black and white.
const PALETTE = [
  '#000000', // black
  '#262626',
  '#4d4d4d',
  '#1a1a1a',
  '#666666',
  '#333333',
  '#808080', // gray
  '#0d0d0d', // dark gray
]

// Get the category string from a feature's properties
export function categoryOf(feature: GeoFeature): string {
  const value = feature.properties?.category
  return typeof value === 'string' && value ? value : 'other'
}

// Get a color from the monochrome palette based on category hash
export function categoryColor(category: string): string {
  let hash = 0
  for (let i = 0; i < category.length; i += 1) {
    hash = (hash * 31 + category.charCodeAt(i)) >>> 0
  }
  return PALETTE[hash % PALETTE.length]
}

// Get a human-readable title from feature properties
export function featureTitle(feature: GeoFeature): string {
  const props = feature.properties ?? {}
  const name = props.name ?? props.title
  if (typeof name === 'string' && name.trim()) return name.trim()
  return `Unnamed ${categoryOf(feature)}`
}

// Walk through geometry coordinates to find center point
export function geometryCenter(feature: GeoFeature): [number, number] | null {
  const geometry = feature.geometry
  if (!geometry) return null
  const walk = (coords: unknown): [number, number] | null => {
    if (!Array.isArray(coords)) return null
    if (coords.length >= 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      return [coords[0], coords[1]]
    }
    for (const child of coords) {
      const found = walk(child)
      if (found) return found
    }
    return null
  }
  return walk(geometry.coordinates)
}

// Compute the bounding box [min/max lon, lat] for a set of features
export function geojsonBounds(features: GeoFeature[]): [[number, number], [number, number]] | null {
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity

const visit = (coords: unknown) => {
    if (!Array.isArray(coords)) return
    if (coords.length >= 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      const lon = coords[0]
      const lat = coords[1]
      if (lon < minLon) minLon = lon
      if (lon > maxLon) maxLon = lon
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
      return
    }
    coords.forEach(visit)
  }

  features.forEach((feature) => visit(feature.geometry?.coordinates))
  if (!Number.isFinite(minLon)) return null
  return [
    [minLon, minLat],
    [maxLon, maxLat],
  ]
}