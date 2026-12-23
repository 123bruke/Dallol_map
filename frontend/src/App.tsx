// Main application component with chat and map panels
import { useCallback, useEffect, useState } from 'react'
import { API_BASE_URL, fetchHealth, sendChat } from './api'
import ChatPanel from './components/ChatPanel'
import Header from './components/Header'
import Map3DPanel from './components/Map3DPanel'
import MapPanel from './components/MapPanel'
import SidePanel from './components/SidePanel'
import type { ChatMessage, ChatResponse, GeoFeature, Health } from './types'

let messageCounter = 0
function nextId(): string {
  messageCounter += 1
  return `${Date.now()}-${messageCounter}`
}

export default function App() {
  // UI state: 2D or 3D map view
  const [view, setView] = useState<'2d' | '3d'>('2d')
  const [infoOpen, setInfoOpen] = useState(false)
  // Chat state
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [result, setResult] = useState<ChatResponse | null>(null)
  // Layer visibility state
  const [visibleLayers, setVisibleLayers] = useState<Record<string, boolean>>({})
  // Selected feature for detailed view
  const [selected, setSelected] = useState<GeoFeature | null>(null)
  // Error states
  const [apiError, setApiError] = useState<string | null>(null)
  const [healthError, setHealthError] = useState<string | null>(null)
  // Health check state
  const [health, setHealth] = useState<Health | null>(null)

  // Refresh API health every 30 seconds
  const refreshHealth = useCallback(async () => {
    try {
      const data = await fetchHealth()
      setHealth(data)
      setHealthError(null)
    } catch (error) {
      setHealth(null)
      setHealthError(
        `Could not reach the API at ${API_BASE_URL}. Start the backend, then refresh.`,
      )
      void error
    }
  }, [])

  useEffect(() => {
    void refreshHealth()
    const timer = window.setInterval(() => void refreshHealth(), 30000)
    return () => window.clearInterval(timer)
  }, [refreshHealth])

  // Handle sending a chat message
  const handleSend = async (text: string) => {
    setLoading(true)
    setApiError(null)
    setMessages((current) => [...current, { id: nextId(), role: 'user', text }])

    try {
      const response = await sendChat(
        text,
        conversationId,
        result?.center ? { lat: result.center.lat, lon: result.center.lon } : null,
      )
      setConversationId(response.conversation_id)
      setResult(response)
      setSelected(null)
      // Update visible layers from response
      setVisibleLayers(
        Object.fromEntries(response.layers.map((layer) => [layer.id, layer.visible !== false])),
      )
      // Build metadata summary
      const metaParts: string[] = []
      if (response.layers.length) metaParts.push(`${response.layers.length} layers`)
      metaParts.push(`${response.geojson.features.length} features`)
      if (response.warnings.length) metaParts.push(`${response.warnings.length} warnings`)
      setMessages((current) => [
        ...current,
        { id: nextId(), role: 'assistant', text: response.answer, meta: metaParts.join(' · ') },
      ])
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      setApiError(message)
      setMessages((current) => [
        ...current,
        {
          id: nextId(),
          role: 'assistant',
          text: `The request failed: ${message}`,
          meta: 'error',
        },
      ])
    } finally {
      setLoading(false)
      void refreshHealth()
    }
  }

  // Start a new chat (clear all state)
  const handleNewChat = () => {
    setMessages([])
    setConversationId(null)
    setResult(null)
    setSelected(null)
    setVisibleLayers({})
    setApiError(null)
  }

  // Toggle visibility of a layer
  const handleToggleLayer = (id: string) => {
    setVisibleLayers((current) => ({ ...current, [id]: current[id] === false }))
  }

  // Derived data from chat result
  const features = result?.geojson.features ?? []
  const layers = result?.layers ?? []
  // Determine header status: ok, degraded, loading, or offline
  const headerStatus: 'ok' | 'degraded' | 'loading' | 'offline' = health
    ? health.status
    : healthError
      ? 'offline'
      : 'loading'

  return (
    <div className="app-shell">
      <Header
        view={view}
        onViewChange={setView}
        status={headerStatus}
        featureCount={features.length}
        infoOpen={infoOpen}
        onToggleInfo={() => setInfoOpen((current) => !current)}
      />

      <main className="workspace">
        <ChatPanel
          messages={messages}
          loading={loading}
          disabled={Boolean(healthError) && !health}
          onSend={(text) => void handleSend(text)}
          onNewChat={handleNewChat}
        />

        <section className="map-panel">
          <div className="map-head">
            <h2>{view === '2d' ? '2D Map' : '3D Map'}</h2>
            <span className="section-tag">
              {result?.center
                ? `Center: ${result.center.label ?? (result.center.lat.toFixed(3) + ', ' + result.center.lon.toFixed(3))}`
                : 'OpenStreetMap basemap'}
            </span>
          </div>
          <div className="map-body">
            {/* Render 2D or 3D map based on view state */}
            {view === '2d' ? (
              <MapPanel
                features={features}
                layers={layers}
                visibleLayers={visibleLayers}
                center={result?.center ?? null}
                onSelect={setSelected}
              />
            ) : (
              <Map3DPanel
                features={features}
                layers={layers}
                visibleLayers={visibleLayers}
                center={result?.center ?? null}
                selected={selected}
                onSelect={setSelected}
              />
            )}
            {/* Display API error if connection failed */}
            {apiError && (
              <div className="api-error" role="alert">
                {apiError}
              </div>
            )}
            <SidePanel
              open={infoOpen}
              onClose={() => setInfoOpen(false)}
              layers={layers}
              visibleLayers={visibleLayers}
              onToggleLayer={handleToggleLayer}
              selected={selected}
              onClearSelected={() => setSelected(null)}
              center={result?.center ?? null}
              sources={result?.sources ?? []}
              trace={result?.trace ?? []}
              warnings={result?.warnings ?? []}
              health={health}
              healthError={healthError}
              onRefreshHealth={() => void refreshHealth()}
              hasResult={Boolean(result)}
            />
          </div>
        </section>
      </main>
    </div>
  )
}