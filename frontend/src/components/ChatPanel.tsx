import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { ChatMessage } from '../types'
import PinIcon from './PinIcon'

interface ChatPanelProps {
  messages: ChatMessage[]
  loading: boolean
  disabled: boolean
  onSend: (message: string) => void
  onNewChat: () => void
}

function renderInline(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g)
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>
    }
    return <span key={index}>{part}</span>
  })
}

function renderText(text: string): ReactNode[] {
  return text.split('\n').map((line, index) => (
    <p key={index}>{renderInline(line)}</p>
  ))
}

export default function ChatPanel({
  messages,
  loading,
  disabled,
  onSend,
  onNewChat,
}: ChatPanelProps) {
  const [value, setValue] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const node = listRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [messages, loading])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const text = value.trim()
    if (text.length < 2 || loading) return
    onSend(text)
    setValue('')
  }

  return (
    <section className="chat-panel">
      <div className="chat-head">
        <span className="chat-head-title">Chat</span>
        <button
          type="button"
          className="new-chat-button"
          onClick={onNewChat}
          disabled={messages.length === 0 && !loading}
        >
          New chat
        </button>
      </div>

      <div className="chat-list" ref={listRef}>
        {messages.length === 0 && (
          <div className="chat-empty">
            <span className="chat-empty-logo">
              <PinIcon size={30} />
            </span>
            <h2>MosebMAP</h2>
            <p>Ask for places, areas, or layers. The map is built for you.</p>
          </div>
        )}

        {messages.map((message) => (
          <div key={message.id} className={`message message-${message.role}`}>
            {message.role === 'assistant' && (
              <span className="message-avatar" aria-hidden="true">
                <PinIcon size={14} />
              </span>
            )}
            <div className="message-body">
              {renderText(message.text)}
              {message.meta && <span className="bubble-meta">{message.meta}</span>}
            </div>
          </div>
        ))}

        {loading && (
          <div className="message message-assistant">
            <span className="message-avatar" aria-hidden="true">
              <PinIcon size={14} />
            </span>
            <div className="message-body typing" aria-label="Loading">
              <span className="dot" />
              <span className="dot" />
              <span className="dot" />
            </div>
          </div>
        )}
      </div>

      <form className="chat-form" onSubmit={submit}>
        <div className="chat-input-wrap">
          <textarea
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                const form = event.currentTarget.form
                if (form) form.requestSubmit()
              }
            }}
            placeholder="Message MosebMAP…"
            rows={1}
            maxLength={4000}
            disabled={disabled}
          />
          <button
            type="submit"
            className="send-button"
            aria-label="Send message"
            disabled={disabled || loading || value.trim().length < 2}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M12 19V5M12 5l-6 6M12 5l6 6"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
        <p className="chat-foot">MosebMAP can make mistakes. Check important information.</p>
      </form>
    </section>
  )
}
