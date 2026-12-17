import type { ThreeMfFormat } from '@/lib/openScadExportFormats';
import { exportColoredOffAsThreeMf } from './threeMfExport';
import { exportColoredOffAsOrcaThreeMf } from './orcaThreeMfExport';
import {
  exportColoredOffAsOrcaPartsThreeMf,
  getOrcaPartsExportOutcome,
} from './orcaSplitSafeThreeMf';
import { MAX_THREE_MF_BYTES } from './threeMfInput';

export async function exportOpenScadThreeMf(
  off: Blob,
  title: string,
  format: ThreeMfFormat,
): Promise<Blob> {
  if (off.size > MAX_THREE_MF_BYTES)
    throw new Error('Color geometry exceeds the browser export limit.');
  const text = await off.text();
  if (format === '3mf') return exportColoredOffAsThreeMf(text, title);
  if (format === 'orca3mf') return exportColoredOffAsOrcaThreeMf(text, title);
  if (format === 'orcaparts3mf')
    return exportColoredOffAsOrcaPartsThreeMf(text, title);
  throw new Error('Unsupported 3MF export format.');
}

export function threeMfExportNotice(blob: Blob, format: ThreeMfFormat): string {
  const outcome = getOrcaPartsExportOutcome(blob);
  if (format === 'orcaparts3mf') {
    if (!outcome)
      throw new Error('Parts export did not report a verified outcome.');
    if (outcome.mode === 'color-only')
      return `Exported Orca Color .3MF instead of Parts (${outcome.reason}). Geometry and colors retained; no independent parts were created.`;
    return `Exported ${outcome.closedParts} closed components. Mixed-color components retain face paint; colors may change after slicer Cut/Split. Map real filaments in the slicer. Closure does not certify printability.`;
  }
  return format === 'orca3mf'
    ? 'Model colors retained. Orca painting supports up to 16 virtual colors; larger palettes retain standard 3MF colors only. Map real filaments in the slicer.'
    : 'Model geometry and face colors exported as standard 3MF.';
}

export function threeMfFilenameExtension(
  blob: Blob,
  format: ThreeMfFormat,
): string {
  if (format === '3mf') return '3mf';
  return format === 'orcaparts3mf' &&
    getOrcaPartsExportOutcome(blob)?.mode === 'multipart'
    ? 'orca-parts.3mf'
    : 'orca-color.3mf';
}
