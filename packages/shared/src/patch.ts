import type { SceneDoc, ScenePatch } from './types';

/** Documents are immutable, so an unchanged object keeps its identity. */
export function diffScene(before: SceneDoc, after: SceneDoc): ScenePatch {
  const old = new Map(before.objects.map((o) => [o.id, o]));
  const upsert = after.objects.filter((o) => old.get(o.id) !== o);
  for (const o of after.objects) old.delete(o.id);
  return {
    baseRev: before.rev,
    rev: after.rev,
    upsert,
    remove: [...old.keys()],
    order: after.objects.map((o) => o.id),
    ...(before.environment !== after.environment && { environment: after.environment }),
  };
}

/** Returns null when the patch does not follow on from `doc`; the viewer must resync. */
export function applyPatch(doc: SceneDoc, patch: ScenePatch): SceneDoc | null {
  if (doc.rev !== patch.baseRev) return null;
  const byId = new Map(doc.objects.map((o) => [o.id, o]));
  for (const id of patch.remove) byId.delete(id);
  for (const o of patch.upsert) byId.set(o.id, o);
  const objects = patch.order.map((id) => byId.get(id));
  if (objects.some((o) => !o)) return null;
  return {
    rev: patch.rev,
    objects: objects as SceneDoc['objects'],
    environment: patch.environment ?? doc.environment,
  };
}
