import type { HostDatabase } from '#database/open';
import { mirrorSource } from '#database/schema';
import { eq } from 'drizzle-orm';

const SOURCE_ID = 1;

/** The primary a mirror copies. */
export interface MirrorSource {
  /** Where to reach it, `https://host:port`. */
  origin: string;
  /** Its public-key fingerprint, `sha256:<hex>`. */
  hostKey: string;
}

export function findMirrorSource(db: HostDatabase): MirrorSource | null {
  const row = db
    .select({ hostKey: mirrorSource.hostKey, origin: mirrorSource.origin })
    .from(mirrorSource)
    .where(eq(mirrorSource.id, SOURCE_ID))
    .get();
  return row ?? null;
}

export function saveMirrorSource(db: HostDatabase, source: MirrorSource): void {
  db.insert(mirrorSource)
    .values({ ...source, id: SOURCE_ID })
    .onConflictDoUpdate({ set: source, target: mirrorSource.id })
    .run();
}

export function deleteMirrorSource(db: HostDatabase): void {
  db.delete(mirrorSource).run();
}
