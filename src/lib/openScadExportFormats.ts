// Bounded subset of Viewer @ 4eb8672fed2585859ef31b255a8d053f90f3beb2.
export const THREE_MF_EXPORT_FORMATS = [
  { id: '3mf', label: '.3MF', description: 'Mesh with model colors' },
  {
    id: 'orca3mf',
    label: 'Orca Color .3MF',
    description: 'Map real filaments in slicer; painting supports 16 colors',
  },
  {
    id: 'orcaparts3mf',
    label: 'Orca Parts .3MF',
    description: 'Separate closed solids; color-only fallback when unsafe',
  },
] as const;

export type ThreeMfFormat = (typeof THREE_MF_EXPORT_FORMATS)[number]['id'];
export type ThreeMfExporter = (format: ThreeMfFormat) => Promise<Blob>;

export function downloadFormatLabel(format: string): string {
  return (
    THREE_MF_EXPORT_FORMATS.find((entry) => entry.id === format)?.label ??
    format.toUpperCase()
  );
}
