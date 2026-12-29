export type ServerEventType =
  | 'quota.updated'
  | 'account.changed'
  | 'alert.triggered'
  | 'adapter.health'
  | 'channel.changed'
  | 'notification.delivery'

export interface ServerEvent {
  type: ServerEventType
  data: Record<string, unknown>
}

export type ServerEventListener = (event: ServerEvent) => void

export class EventBus {
  private readonly listeners = new Set<ServerEventListener>()

  subscribe(listener: ServerEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(type: ServerEventType, data: Record<string, unknown>): void {
    const event: ServerEvent = { type, data }
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        // listener errors must not affect polling
      }
    }
  }

  listenerCount(): number {
    return this.listeners.size
  }
}
