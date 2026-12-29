import type { AlertEventRecord, AlertRule, QuotaSnapshot } from '../core/types'
import { buildWindowKey } from '../core/status'
import type { Repository } from '../store/repository'

export function ruleMatches(rule: AlertRule, credentialId: string, meterKey: string): boolean {
  if (!rule.enabled) return false
  if (rule.credentialId !== null && rule.credentialId !== credentialId) return false
  if (rule.meterKey === '*') return true
  if (rule.meterKey.endsWith('*')) return meterKey.startsWith(rule.meterKey.slice(0, -1))
  return rule.meterKey === meterKey
}

export class AlertEngine {
  constructor(private readonly repo: Repository) {}

  evaluate(snapshot: QuotaSnapshot, now: number = snapshot.fetchedAt): AlertEventRecord[] {
    const rules = this.repo.listAlertRules()
    const emitted: AlertEventRecord[] = []
    for (const meter of snapshot.meters) {
      if (typeof meter.percent !== 'number' || !Number.isFinite(meter.percent)) continue
      // "limited" means exhausted, which should satisfy the highest severity threshold even if percent < 100.
      const effective = meter.limited ? 100 : meter.percent
      const satisfied = rules
        .filter((rule) => ruleMatches(rule, snapshot.credentialId, meter.key) && effective >= rule.threshold)
        .sort((a, b) => {
          const sev = (b.severity === 'critical' ? 1 : 0) - (a.severity === 'critical' ? 1 : 0)
          return sev !== 0 ? sev : b.threshold - a.threshold
        })
      if (satisfied.length === 0) continue
      const rule = satisfied[0]
      const windowKey = buildWindowKey(meter.key, meter.resetsAt, now)
      const id = this.repo.insertAlertEvent({
        ruleId: rule.id,
        credentialId: snapshot.credentialId,
        meterKey: meter.key,
        triggeredAt: now,
        windowKey,
        value: meter.percent,
        resetAt: meter.resetsAt ?? null,
        source: snapshot.source,
      })
      if (id === null) continue
      emitted.push({
        id,
        ruleId: rule.id,
        credentialId: snapshot.credentialId,
        meterKey: meter.key,
        severity: rule.severity,
        threshold: rule.threshold,
        value: meter.percent,
        source: snapshot.source,
        triggeredAt: now,
        resetAt: meter.resetsAt ?? null,
        windowKey,
      })
    }
    return emitted
  }
}
