export type MirrorPlatform = "slack" | "deadsimplechat";
export type MirrorDirection = "slack->dsc" | "dsc->slack";

export interface MirrorStore {
  has(platform: MirrorPlatform, messageId: string): boolean;
  set(platform: MirrorPlatform, messageId: string): void;
  hasContent(direction: MirrorDirection, signature: string): boolean;
  setContent(direction: MirrorDirection, signature: string): void;
}

const now = (): number => Date.now();

export class InMemoryMirrorStore implements MirrorStore {
  private readonly ttlMs: number;

  private readonly store = new Map<string, number>();
  private readonly contentStore = new Map<string, number>();

  constructor(ttlMs: number) {
    this.ttlMs = ttlMs;
  }

  has(platform: MirrorPlatform, messageId: string): boolean {
    this.pruneExpired();
    const key = this.key(platform, messageId);
    const expiresAt = this.store.get(key);
    if (!expiresAt) {
      return false;
    }
    if (expiresAt < now()) {
      this.store.delete(key);
      return false;
    }
    return true;
  }

  set(platform: MirrorPlatform, messageId: string): void {
    const key = this.key(platform, messageId);
    this.store.set(key, now() + this.ttlMs);
  }

  hasContent(direction: MirrorDirection, signature: string): boolean {
    this.pruneExpired();
    const key = this.contentKey(direction, signature);
    const expiresAt = this.contentStore.get(key);
    if (!expiresAt) {
      return false;
    }
    if (expiresAt < now()) {
      this.contentStore.delete(key);
      return false;
    }
    return true;
  }

  setContent(direction: MirrorDirection, signature: string): void {
    const key = this.contentKey(direction, signature);
    this.contentStore.set(key, now() + this.ttlMs);
  }

  private key(platform: MirrorPlatform, messageId: string): string {
    return `${platform}:${messageId}`;
  }

  private contentKey(direction: MirrorDirection, signature: string): string {
    return `${direction}:${signature}`;
  }

  private pruneExpired(): void {
    const deadline = now();
    for (const [key, expiresAt] of this.store.entries()) {
      if (expiresAt < deadline) {
        this.store.delete(key);
      }
    }
    for (const [key, expiresAt] of this.contentStore.entries()) {
      if (expiresAt < deadline) {
        this.contentStore.delete(key);
      }
    }
  }
}
