// Type definitions for the Dallol map application

export interface Geometry {
  type: string
  coordinates: unknown
}

export interface GeoFeature {
  type: 'Feature'
  id?: string | number
  geometry: Geometry | null
  properties: Record<string, unknown>
}

export interface Layer {
  id: string
  name: string
  visible: boolean
  count: number
}

export interface Center {
  lat: number
  lon: number
  label?: string
}

export interface ChatResponse {
  conversation_id: string
  answer: string
  geojson: { type: 'FeatureCollection'; features: GeoFeature[] }
  layers: Layer[]
  center: Center | null
  trace: string[]
  sources: string[]
  warnings: string[]
}

export interface Health {
  status: 'ok' | 'degraded'
  app: string
  gemini_configured: boolean
  gemini_model: string
  mcp_servers: Record<string, boolean>
  cache?: Record<string, unknown>
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  meta?: string
}