import type { Center, GeoFeature, Health, Layer } from '../types'
import { categoryColor, featureTitle, geometryCenter } from '../utils'

interface SidePanelProps {
  open: boolean
  onClose: () => void
  layers: Layer[]
  visibleLayers: Record<string, boolean>
  onToggleLayer: (id: string) => void
  selected: GeoFeature | null
  onClearSelected: () => void
  center: Center | null
  sources: string[]
  trace: string[]
  warnings: string[]
  health: Health | null
  healthError: string | null
  onRefreshHealth: () => void
  hasResult: boolean
}

export default function SidePanel({
  open,
  onClose,
  layers,
  visibleLayers,
  onToggleLayer,
  selected,
  onClearSelected,
  center,
  sources,
  trace,
  warnings,
  health,
  healthError,
  onRefreshHealth,
  hasResult,
}: SidePanelProps) {
  const coords = selected ? geometryCenter(selected) : null
  const properties = selected ? Object.entries(selected.properties ?? {}) : []

  return (
    <aside className={`side-panel ${open ? 'open' : ''}`} aria-hidden={!open}>
      <div className="side-head">
        <h2>Layers &amp; info</h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close panel">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M6 6l12 12M18 6L6 18"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      <section className="side-section">
        <div className="section-head">
          <h3>Layers</h3>
          <span className="section-tag">{layers.length}</span>
        </div>
        {layers.length === 0 ? (
          <p className="muted">Layers appear after the first request.</p>
        ) : (
          <ul className="layer-list">
            {layers.map((layer) => {
              const visible = visibleLayers[layer.id] !== false
              return (
                <li key={layer.id}>
                  <label className="layer-row">
                    <input
                      type="checkbox"
                      checked={visible}
                      onChange={() => onToggleLayer(layer.id)}
                    />
                    <span
                      className="swatch"
                      style={{ background: categoryColor(layer.id) }}
                      aria-hidden="true"
                    />
                    <span className="layer-name">{layer.name}</span>
                    <span className="layer-count">{layer.count}</span>
                  </label>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className="side-section">
        <div className="section-head">
          <h3>Feature details</h3>
          {selected && (
            <button type="button" className="link-button" onClick={onClearSelected}>
              Clear
            </button>
          )}
        </div>
        {!selected ? (
          <p className="muted">Click a feature on the map to inspect its attributes.</p>
        ) : (
          <div className="feature-detail">
            <h4>{featureTitle(selected)}</h4>
            <p className="feature-category">
              <span
                className="swatch"
                style={{
                  background: categoryColor(String(selected.properties?.category ?? 'other')),
                }}
                aria-hidden="true"
              />
              {String(selected.properties?.category ?? 'other')}
            </p>
            {coords && (
              <p className="feature-coords">
                {coords[1].toFixed(5)}, {coords[0].toFixed(5)}
              </p>
            )}
            <dl className="props">
              {properties.map(([key, value]) => (
                <div key={key} className="prop-row">
                  <dt>{key}</dt>
                  <dd>{typeof value === 'object' ? JSON.stringify(value) : String(value ?? '—')}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </section>

      <section className="side-section">
        <div className="section-head">
          <h3>Sources</h3>
          <span className="section-tag">{sources.length}</span>
        </div>
        {sources.length === 0 ? (
          <p className="muted">No sources recorded yet.</p>
        ) : (
          <ul className="chip-list">
            {sources.map((source) => (
              <li key={source} className="chip">
                {source}
              </li>
            ))}
          </ul>
        )}
        {center?.label && <p className="muted small">Resolved center: {center.label}</p>}
      </section>

      <section className="side-section">
        <div className="section-head">
          <h3>Agent trace</h3>
          <span className="section-tag">{trace.length}</span>
        </div>
        {trace.length === 0 ? (
          <p className="muted">Workflow steps appear here after a request.</p>
        ) : (
          <ol className="trace-list">
            {trace.map((step, index) => (
              <li key={`${index}-${step}`}>{step}</li>
            ))}
          </ol>
        )}
      </section>

      {warnings.length > 0 && (
        <section className="side-section section-warning">
          <div className="section-head">
            <h3>Warnings</h3>
            <span className="section-tag">{warnings.length}</span>
          </div>
          <ul className="warning-list">
            {warnings.map((warning, index) => (
              <li key={`${index}-${warning}`}>{warning}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="side-section">
        <div className="section-head">
          <h3>Service status</h3>
          <button type="button" className="link-button" onClick={onRefreshHealth}>
            Refresh
          </button>
        </div>
        {healthError && <p className="warning-text">{healthError}</p>}
        {!health && !healthError && <p className="muted">Checking services…</p>}
        {health && (
          <ul className="status-list">
            <li>
              <span>API</span>
              <span className={`badge ${health.status === 'ok' ? 'badge-ok' : 'badge-warn'}`}>
                {health.status}
              </span>
            </li>
            <li>
              <span>Gemini</span>
              <span className={`badge ${health.gemini_configured ? 'badge-ok' : 'badge-warn'}`}>
                {health.gemini_configured ? 'configured' : 'not configured'}
              </span>
            </li>
            {Object.entries(health.mcp_servers ?? {}).map(([name, online]) => (
              <li key={name}>
                <span>MCP {name}</span>
                <span className={`badge ${online ? 'badge-ok' : 'badge-warn'}`}>
                  {online ? 'online' : 'offline'}
                </span>
              </li>
            ))}
          </ul>
        )}
        {!hasResult && !healthError && (
          <p className="muted small">Waiting for the first map request.</p>
        )}
      </section>
    </aside>
  )
}
