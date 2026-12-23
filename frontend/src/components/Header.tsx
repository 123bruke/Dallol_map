import PinIcon from './PinIcon'

interface HeaderProps {
  view: '2d' | '3d'
  onViewChange: (view: '2d' | '3d') => void
  status: 'ok' | 'degraded' | 'loading' | 'offline'
  featureCount: number
  infoOpen: boolean
  onToggleInfo: () => void
}

const STATUS_LABEL: Record<HeaderProps['status'], string> = {
  ok: 'Online',
  degraded: 'Degraded',
  loading: 'Checking',
  offline: 'Offline',
}

export default function Header({
  view,
  onViewChange,
  status,
  featureCount,
  infoOpen,
  onToggleInfo,
}: HeaderProps) {
  return (
    <header className="app-header">
      <div className="brand">
        <span className="brand-logo">
          <PinIcon size={22} />
        </span>
        <h1>MosebMAP</h1>
      </div>

      <div className="header-meta">
        <span className="feature-pill">{featureCount} features</span>
        <span className={`status-pill status-${status}`}>
          <i aria-hidden="true" />
          {STATUS_LABEL[status]}
        </span>
        <div className="view-toggle" role="group" aria-label="Map mode">
          <button
            type="button"
            className={view === '2d' ? 'active' : ''}
            onClick={() => onViewChange('2d')}
          >
            2D
          </button>
          <button
            type="button"
            className={view === '3d' ? 'active' : ''}
            onClick={() => onViewChange('3d')}
          >
            3D
          </button>
        </div>
        <button
          type="button"
          className={`info-toggle ${infoOpen ? 'active' : ''}`}
          onClick={onToggleInfo}
          aria-pressed={infoOpen}
        >
          Layers &amp; info
        </button>
      </div>
    </header>
  )
}
