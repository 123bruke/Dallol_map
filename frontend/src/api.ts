// API helpers for the Dallol map application

import type { ChatResponse, Health } from './types'

// API base URL from environment variable, defaulting to local development server
export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000'
).replace(/\/$/, '')

// Parse error response from API
async function parseError(response: Response): Promise<string> {
  try {
    const data = await response.json()
    if (typeof data?.detail === 'string') return data.detail
    return JSON.stringify(data)
  } catch {
    return `${response.status} ${response.statusText}`
  }
}

// Check API health status
export async function fetchHealth(): Promise<Health> {
  const response = await fetch(`${API_BASE_URL}/api/health`)
  if (!response.ok) throw new Error(await parseError(response))
  return response.json()
}

// Send a chat message to the API and get a response
export async function sendChat(
  message: string,
  conversationId: string | null,
  center: { lat: number; lon: number } | null,
): Promise<ChatResponse> {
  const response = await fetch(`${API_BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message,
      conversation_id: conversationId,
      map_context: center ? { center } : {},
    }),
  })
  if (!response.ok) throw new Error(await parseError(response))
  return response.json()
}