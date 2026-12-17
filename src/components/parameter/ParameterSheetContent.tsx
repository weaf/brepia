import {
  THREE_MF_EXPORT_FORMATS,
  downloadFormatLabel,
  type ThreeMfExporter,
  type ThreeMfFormat,
} from '@/lib/openScadExportFormats';
import {
  threeMfExportNotice,
  threeMfFilenameExtension,
} from '@/utils/openScadThreeMfExport';
import { downloadFile, generateDownloadFilename } from '@/utils/downloadUtils';
import type { ReactNode } from 'react';
import { Download, ChevronUp } from 'lucide-react';
import { useEffect, useState, useRef, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import type { OpenScadProject } from '@shared/openScadProject';
import type { Parameter } from '@shared/types';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ParameterInput } from '@/components/parameter/ParameterInput';
import { validateParameterValue } from '@/utils/parameterUtils';
import {
  downloadSTLFile,
  downloadOpenSCADFile,
  downloadDXFFile,
  downloadSTEPFile,
  type DxfExporter,
} from '@/utils/downloadUtils';
import { useToast } from '@/hooks/use-toast';
import { useConversation } from '@/contexts/ConversationContext';
import { persistConversationExport } from '@/services/conversationExports';
import { exportStep } from '@/services/stepExport';
import { ActivityIndicator } from '@/components/brand';

interface ParameterSheetContentProps {
  renderSavedVariants?: (flush: () => void) => ReactNode;
  disabled?: boolean;
  parameters: Parameter[];
  onParameterChange: (parameters: Parameter[]) => void;
  currentOutput?: Blob;
  threeMfExporter?: ThreeMfExporter | null;
  dxfExporter?: DxfExporter | null;
  project?: OpenScadProject;
  code?: string;
}

type DownloadFormat = 'stl' | 'scad' | 'dxf' | 'step' | ThreeMfFormat;

export function ParameterSheetContent({
  parameters,
  renderSavedVariants,
  disabled,
  onParameterChange,
  currentOutput,
  dxfExporter,
  threeMfExporter,
  project,
  code,
}: ParameterSheetContentProps) {
  const { toast } = useToast();
  const { conversation } = useConversation();
  const [selectedFormat, setSelectedFormat] = useState<DownloadFormat>('stl');
  const [isExporting, setIsExporting] = useState(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingParametersRef = useRef<Parameter[] | null>(null);
  const latestParametersRef = useRef(parameters);

  useEffect(() => {
    latestParametersRef.current = parameters;
  }, [parameters]);

  // Always flush through the latest callback — the unmount flush below runs
  // with `[]` deps, so without this ref it would call a stale closure.
  const onParameterChangeRef = useRef(onParameterChange);
  useEffect(() => {
    onParameterChangeRef.current = onParameterChange;
  }, [onParameterChange]);

  // On unmount, flush any pending debounced edit instead of dropping it. The
  // editor remounts on `key={conversation.id}`, so an edit made within the
  // 200ms window just before navigating away would otherwise be lost.
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      if (pendingParametersRef.current) {
        onParameterChangeRef.current(pendingParametersRef.current);
        pendingParametersRef.current = null;
      }
    };
  }, []);

  const flushParameters = () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (pendingParametersRef.current) {
      onParameterChange(pendingParametersRef.current);
      pendingParametersRef.current = null;
    }
  };

  const debouncedSubmit = useCallback(
    (params: Parameter[]) => {
      pendingParametersRef.current = params;

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }

      debounceTimerRef.current = setTimeout(() => {
        if (pendingParametersRef.current) {
          onParameterChange(pendingParametersRef.current);
          latestParametersRef.current = pendingParametersRef.current;
          pendingParametersRef.current = null;
        }
      }, 200);
    },
    [onParameterChange],
  );

  const handleCommit = (param: Parameter, value: Parameter['value']) => {
    const validatedValue = validateParameterValue(param, value);
    const updatedParam = { ...param, value: validatedValue };
    const baseParameters =
      pendingParametersRef.current ?? latestParametersRef.current;
    const updatedParameters = baseParameters.map((p) =>
      p.name === param.name ? updatedParam : p,
    );

    debouncedSubmit(updatedParameters);
  };

  const persistExportBestEffort = useCallback(
    (format: 'stl' | 'dxf', file: Blob) => {
      if (!conversation.id || !project) return;
      void persistConversationExport({
        conversationId: conversation.id,
        format,
        project,
        file,
      }).catch((error) => {
        // Browser download is the primary user action. Workspace mirroring is
        // best-effort and must not turn a successful mobile download into a
        // failed export.
        console.warn(
          `[conversation-workspace] Failed to persist mobile ${format.toUpperCase()} export:`,
          error,
        );
      });
    },
    [conversation.id, project],
  );

  const handleDownloadSTL = () => {
    if (!currentOutput) return;
    downloadSTLFile(currentOutput);
    persistExportBestEffort('stl', currentOutput);
  };

  const handleDownloadOpenSCAD = () => {
    if (!code) return;
    // Project sources are mirrored under models/, matching desktop behavior;
    // a .scad browser download does not create a duplicate exports/ artifact.
    downloadOpenSCADFile(code);
  };

  const handleDownloadDXF = async () => {
    if (!dxfExporter) return;

    try {
      setIsExporting(true);
      const dxfOutput = await dxfExporter();
      downloadDXFFile(dxfOutput);
      persistExportBestEffort('dxf', dxfOutput);
    } catch (error) {
      console.error('[OpenSCAD] Failed to export DXF:', error);
      toast({
        title: 'DXF export failed',
        description:
          error instanceof Error
            ? error.message
            : 'Brepia could not export this model as DXF.',
        variant: 'destructive',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadSTEP = async () => {
    if (!project || !conversation.id) return;

    try {
      setIsExporting(true);
      const result = await exportStep(project, conversation.id);
      downloadSTEPFile(result.file);
      if (result.warningCount > 0) {
        toast({
          title: 'STEP exported with fallbacks',
          description:
            'Some OpenSCAD operations could not stay analytic and were converted using mesh fallback geometry.',
        });
      }
    } catch (error) {
      console.error('[STEP] Failed to export STEP:', error);
      toast({
        title: 'STEP export failed',
        description:
          error instanceof Error
            ? error.message
            : 'Brepia could not export this model as STEP.',
        variant: 'destructive',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadThreeMf = async (format: ThreeMfFormat) => {
    if (!threeMfExporter) return;
    try {
      setIsExporting(true);
      const output = await threeMfExporter(format);
      const description = threeMfExportNotice(output, format);
      const suffix = threeMfFilenameExtension(output, format);
      downloadFile({
        content: output,
        filename: generateDownloadFilename({ extension: suffix }),
        mimeType: 'model/3mf',
      });
      toast({ title: '3MF exported', description });
    } catch (error) {
      toast({
        title: '3MF export failed',
        description:
          error instanceof Error
            ? error.message
            : 'Brepia could not export this model as 3MF.',
        variant: 'destructive',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const downloadHandlers: Record<DownloadFormat, () => void | Promise<void>> = {
    '3mf': () => handleDownloadThreeMf('3mf'),
    orca3mf: () => handleDownloadThreeMf('orca3mf'),
    orcaparts3mf: () => handleDownloadThreeMf('orcaparts3mf'),
    stl: handleDownloadSTL,
    scad: handleDownloadOpenSCAD,
    dxf: handleDownloadDXF,
    step: handleDownloadSTEP,
  };
  const formatAvailable: Record<DownloadFormat, boolean> = {
    '3mf': !!threeMfExporter && !isExporting && !disabled,
    orca3mf: !!threeMfExporter && !isExporting && !disabled,
    orcaparts3mf: !!threeMfExporter && !isExporting && !disabled,
    stl: !!currentOutput,
    scad: !!code,
    dxf: !!dxfExporter && !isExporting,
    step: !!project && !!conversation.id && !isExporting,
  };

  const handleDownload = async () => {
    await downloadHandlers[selectedFormat]();
  };
  const isDownloadDisabled = isExporting || !formatAvailable[selectedFormat];
  const isAnyFormatAvailable = Object.values(formatAvailable).some(Boolean);

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <ScrollArea className="min-h-0 w-full flex-1 px-4">
        {renderSavedVariants?.(flushParameters)}
        <fieldset
          disabled={disabled}
          className="flex min-w-0 flex-col gap-6 pt-2 pb-4"
        >
          {parameters.map((param) => (
            <ParameterInput
              key={param.name}
              param={param}
              handleCommit={handleCommit}
            />
          ))}
        </fieldset>
      </ScrollArea>
      <div className="flex w-full flex-col gap-4 p-4">
        <div className="border-adam-neutral-700 flex border-t pt-2">
          <Button
            onClick={handleDownload}
            disabled={isDownloadDisabled}
            aria-label={`download ${downloadFormatLabel(selectedFormat)} file`}
            className="bg-adam-neutral-50 text-adam-neutral-800 hover:bg-adam-neutral-100 hover:text-adam-neutral-900 flex-1 rounded-r-none"
          >
            {isExporting ? (
              <ActivityIndicator
                label={`Exporting ${downloadFormatLabel(selectedFormat)}`}
                size="sm"
                dotClassName="mr-2 bg-adam-neutral-800"
              />
            ) : (
              <Download className="mr-2 h-4 w-4" />
            )}
            {downloadFormatLabel(selectedFormat)}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                disabled={!isAnyFormatAvailable}
                aria-label="select download format"
                className="border-adam-neutral-300 bg-adam-neutral-50 text-adam-neutral-800 hover:bg-adam-neutral-100 hover:text-adam-neutral-900 rounded-l-none border-l px-2"
              >
                <ChevronUp className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-72 max-w-[calc(100vw-2rem)]"
            >
              <DropdownMenuItem
                onClick={() => setSelectedFormat('stl')}
                disabled={!formatAvailable.stl}
                className="text-adam-text-primary grid cursor-pointer grid-cols-3"
              >
                <span className="text-sm">.STL</span>
                <span className="text-adam-text-primary/60 col-span-2 text-xs">
                  3D Printing
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setSelectedFormat('step')}
                disabled={!formatAvailable.step}
                className="text-adam-text-primary grid cursor-pointer grid-cols-3"
              >
                <span className="text-sm">.STEP</span>
                <span className="text-adam-text-primary/60 col-span-2 text-xs">
                  3D CAD Exchange
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setSelectedFormat('scad')}
                disabled={!formatAvailable.scad}
                className="text-adam-text-primary grid cursor-pointer grid-cols-3"
              >
                <span className="text-sm">.SCAD</span>
                <span className="text-adam-text-primary/60 col-span-2 text-xs">
                  OpenSCAD Code
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setSelectedFormat('dxf')}
                disabled={!formatAvailable.dxf}
                className="text-adam-text-primary grid cursor-pointer grid-cols-3"
              >
                <span className="text-sm">.DXF</span>
                <span className="text-adam-text-primary/60 col-span-2 text-xs">
                  2D Projection to the (x,y) plane
                </span>
              </DropdownMenuItem>
              {THREE_MF_EXPORT_FORMATS.map((format) => (
                <DropdownMenuItem
                  key={format.id}
                  onClick={() => setSelectedFormat(format.id)}
                  disabled={!formatAvailable[format.id]}
                  className="text-adam-text-primary flex cursor-pointer flex-col items-start gap-1"
                >
                  <span className="text-sm">{format.label}</span>
                  <span className="text-adam-text-primary/60 text-xs whitespace-normal">
                    {format.description}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}
