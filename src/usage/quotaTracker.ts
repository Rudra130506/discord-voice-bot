import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

interface UsageStoreData {
  date: string;
  guildsMs: Record<string, number>;
}

/**
 * Tracks daily voice usage minutes per Discord guild without storing any audio.
 */
export class DailyQuotaTracker {
  private readonly limitMs: number;
  private readonly persistPath: string | null;
  private store: UsageStoreData;

  constructor(
    dailyLimitMinutes: number,
    persistPath: string | null = resolve(process.cwd(), 'data', 'usage.json'),
    private readonly nowProvider: () => Date = () => new Date()
  ) {
    this.limitMs = dailyLimitMinutes > 0 ? dailyLimitMinutes * 60_000 : 0;
    this.persistPath = persistPath;
    this.store = this.loadInitialStore();
  }

  private currentDateKey(): string {
    return this.nowProvider().toISOString().slice(0, 10);
  }

  private loadInitialStore(): UsageStoreData {
    const today = this.currentDateKey();
    if (!this.persistPath) {
      return { date: today, guildsMs: {} };
    }
    try {
      const raw = readFileSync(this.persistPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<UsageStoreData>;
      if (parsed.date === today && parsed.guildsMs && typeof parsed.guildsMs === 'object') {
        return { date: today, guildsMs: { ...parsed.guildsMs } };
      }
    } catch {
      // File may not exist on first run; start clean.
    }
    return { date: today, guildsMs: {} };
  }

  private rolloverIfNeeded(): void {
    const today = this.currentDateKey();
    if (this.store.date !== today) {
      this.store = { date: today, guildsMs: {} };
      this.save();
    }
  }

  private save(): void {
    if (!this.persistPath) return;
    try {
      mkdirSync(dirname(this.persistPath), { recursive: true });
      writeFileSync(this.persistPath, JSON.stringify(this.store, null, 2), 'utf8');
    } catch (err) {
      console.warn('[QuotaTracker] Failed to persist daily usage:', err);
    }
  }

  isEnabled(): boolean {
    return this.limitMs > 0;
  }

  getUsedMs(guildId: string): number {
    this.rolloverIfNeeded();
    return this.store.guildsMs[guildId] ?? 0;
  }

  getRemainingMs(guildId: string): number {
    if (!this.isEnabled()) return Number.POSITIVE_INFINITY;
    return Math.max(0, this.limitMs - this.getUsedMs(guildId));
  }

  isLimitReached(guildId: string): boolean {
    if (!this.isEnabled()) return false;
    return this.getUsedMs(guildId) >= this.limitMs;
  }

  recordUsageMs(guildId: string, deltaMs: number): void {
    if (deltaMs <= 0) return;
    this.rolloverIfNeeded();
    this.store.guildsMs[guildId] = (this.store.guildsMs[guildId] ?? 0) + deltaMs;
    this.save();
  }

  formatSummary(guildId: string): string {
    if (!this.isEnabled()) return 'unlimited';
    const usedMin = (this.getUsedMs(guildId) / 60_000).toFixed(1);
    const limitMin = Math.round(this.limitMs / 60_000);
    return `${usedMin}/${limitMin} min used today`;
  }
}
