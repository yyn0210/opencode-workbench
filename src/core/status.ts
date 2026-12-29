import type { QuotaMeter, QuotaStatus } from './types'

export const DEFAULT_WARNING_THRESHOLD = 80
export const DEFAULT_CRITICAL_THRESHOLD = 95

export function deriveStatus(meters: QuotaMeter[]): QuotaStatus {
  if (meters.length === 0) return 'unknown'
  if (meters.some((m) => m.limited)) return 'exhausted'
  if (meters.some((m) => m.percent >= DEFAULT_CRITICAL_THRESHOLD)) return 'critical'
  if (meters.some((m) => m.percent >= DEFAULT_WARNING_THRESHOLD)) return 'warning'
  return 'healthy'
}

export function meterStatus(meter: QuotaMeter): QuotaStatus {
  if (meter.limited) return 'exhausted'
  if (meter.percent >= DEFAULT_CRITICAL_THRESHOLD) return 'critical'
  if (meter.percent >= DEFAULT_WARNING_THRESHOLD) return 'warning'
  return 'healthy'
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function isoWeek(nowMs: number): string {
  const d = new Date(Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate()))
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
  return `${d.getUTCFullYear()}-W${pad2(week)}`
}

/** UTC natural bucket for window dedup when a provider does not return resetsAt. */
export function naturalBucket(meterKey: string, nowMs: number): string {
  const d = new Date(nowMs)
  const y = d.getUTCFullYear()
  const mo = pad2(d.getUTCMonth() + 1)
  const day = pad2(d.getUTCDate())
  const hh = pad2(d.getUTCHours())
  if (meterKey.startsWith('rolling')) return `h:${y}-${mo}-${day}T${hh}`
  if (meterKey.startsWith('weekly')) return `w:${isoWeek(nowMs)}`
  if (meterKey.startsWith('monthly') || meterKey.startsWith('budget')) return `m:${y}-${mo}`
  return `d:${y}-${mo}-${day}`
}

export function buildWindowKey(meterKey: string, resetsAt: number | undefined, nowMs: number): string {
  const window = typeof resetsAt === 'number' && Number.isFinite(resetsAt) ? String(resetsAt) : naturalBucket(meterKey, nowMs)
  return `${meterKey}:${window}`
}

export function formatError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
