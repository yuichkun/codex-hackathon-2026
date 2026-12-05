// The drum groove changes note hits while carrying its single input phrase's controller performance.
import type { ControllerEvent, NoteRegion, Project } from '../core/schema.ts';

export const drumGroove = 'drum-groove';

export function skillControllers(
  project: Project,
  region: NoteRegion,
  generated: ControllerEvent[] | undefined,
): ControllerEvent[] | undefined {
  const { source } = region;
  if (source.kind !== 'skill' || source.skill !== drumGroove || source.material.length !== 1)
    return generated;
  const material = project.tracks
    .flatMap((track) => track.regions)
    .find((item) => item.id === source.material[0]);
  if (material?.kind !== 'notes') return generated;
  const end = Math.min(region.length, material.length);
  const inherited = material.controllers.filter((event) => event.at >= 0 && event.at < end);
  // replaceNotes copies each event when writing the real or preview project.
  return inherited.length ? [...inherited, ...(generated ?? [])] : generated;
}
