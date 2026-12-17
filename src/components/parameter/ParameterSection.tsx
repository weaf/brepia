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
import { RefreshCcw, Download, ChevronUp, ChevronDown } from 'lucide-react';
import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import type { OpenScadProject } from '@shared/openScadProject';
import type { Parameter } from '@shared/types';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { ParameterInput } from '@/components/parameter/ParameterInput';
import {
  validateParameterValue,
  isColorParameter,
} from '@/utils/parameterUtils';
import {
  downloadSTLFile,
  downloadOpenSCADFile,
  downloadDXFFile,
  downloadSTEPFile,
} from '@/utils/downloadUtils';
import type { DxfExporter } from '@/utils/downloadUtils';
import { useToast } from '@/hooks/use-toast';
import { useConversation } from '@/contexts/ConversationContext';
import { persistConversationExport } from '@/services/conversationExports';
import { exportStep } from '@/services/stepExport';
import { ActivityIndicator } from '@/components/brand';

interface ParameterSectionProps {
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

export function ParameterSection({
  parameters,
  renderSavedVariants,
  disabled,
  onParameterChange,
  currentOutput,
  dxfExporter,
  threeMfExporter,
  project,
  code,
}: ParameterSectionProps) {
  const { toast } = useToast();
  const { conversation } = useConversation();
  const [selectedFormat, setSelectedFormat] = useState<DownloadFormat>('stl');
  const [isExporting, setIsExporting] = useState(false);

  // Split params into the main list (non-color, shown by default) and a
  // collapsible Colors group below it. Keeps the dimensions the user
  // usually wants front-and-center while colors stay one click away.
  const { mainParameters, colorParameters } = useMemo(() => {
    const main: Parameter[] = [];
    const color: Parameter[] = [];
    for (const p of parameters) {
      if (isColorParameter(p)) color.push(p);
      else main.push(p);
    }
    return { mainParameters: main, colorParameters: color };
  }, [parameters]);
  const [colorsOpen, setColorsOpen] = useState(true);
  const [dimensionsOpen, setDimensionsOpen] = useState(true);

  // Debounce timer for compilation
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingParametersRef = useRef<Parameter[] | null>(null);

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

  // Debounced submit function
  const debouncedSubmit = useCallback(
    (params: Parameter[]) => {
      // Store the parameters to submit
      pendingParametersRef.current = params;

      // Clear existing timer
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }

      // Set new debounced timer (200ms delay)
      debounceTimerRef.current = setTimeout(() => {
        if (pendingParametersRef.current) {
          onParameterChange(pendingParametersRef.current);
          pendingParametersRef.current = null;
        }
      }, 200);
    },
    [onParameterChange],
  );

  const handleCommit = (param: Parameter, value: Parameter['value']) => {
    const validatedValue = validateParameterValue(param, value);

    const updatedParam = { ...param, value: validatedValue };
    const updatedParameters = parameters.map((p) =>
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
        // Workspace persistence must never turn a successful browser download
        // into a failed export. Surface it only as a diagnostic warning.
        console.warn(
          `[conversation-workspace] Failed to persist ${format.toUpperCase()} export:`,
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
    // The project source is already mirrored under models/current/ plus an
    // immutable revision, so a .scad browser download needs no second copy in
    // exports/.
    downloadOpenSCADFile(code);
  };

  const handleDownloadDXF = async () => {
    if (!dxfExporter) return;

    // DXF is async, generated on click via a fresh OpenSCAD compile, it can reject.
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

  // Per-format dispatch tables — each supported format is a single line in each map.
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
  // Keep the format menu available when any download format has content.
  const isAnyFormatAvailable = Object.values(formatAvailable).some(Boolean);

  return (
    <div className="bg-adam-bg-secondary-dark h-full w-full max-w-full border-l border-gray-200/20 dark:border-gray-800">
      <div className="border-adam-neutral-700 from-adam-bg-secondary-dark to-adam-bg-secondary-dark/95 flex h-14 items-center justify-between border-b bg-linear-to-r px-6 py-6">
        <div className="flex items-center gap-2">
          <span className="text-adam-text-primary text-lg font-semibold tracking-tight">
            Parameters
          </span>
        </div>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                className="text-adam-text-primary [@media(hover:hover)]:hover:bg-adam-neutral-950 [@media(hover:hover)]:hover:text-adam-neutral-10 h-8 w-8 rounded-full p-0 transition-colors"
                disabled={disabled || parameters.length === 0}
                onClick={() => {
                  const newParameters = parameters.map((param) => ({
                    ...param,
                    value: param.defaultValue,
                  }));
                  onParameterChange(newParameters);
                }}
              >
                <RefreshCcw className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>Reset all parameters</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
      <div className="flex h-[calc(100%-3.5rem)] flex-col justify-between overflow-hidden">
        <ScrollArea className="flex-1 px-6 py-6">
          {renderSavedVariants?.(flushParameters)}
          <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-3">
            {mainParameters.length > 0 && (
              <Collapsible
                open={dimensionsOpen}
                onOpenChange={setDimensionsOpen}
              >
                <CollapsibleTrigger
                  aria-label={`${dimensionsOpen ? 'Collapse' : 'Expand'} dimension parameters`}
                  className="group text-adam-text-primary flex w-full items-center justify-between gap-2 rounded-md py-1 text-xs font-semibold transition-colors focus:outline-hidden"
                >
                  <span className="flex items-center gap-2">
                    Dimensions
                    <span className="text-adam-neutral-400 text-[10px]">
                      {mainParameters.length}
                    </span>
                  </span>
                  <ChevronDown
                    className={`text-adam-neutral-400 group-hover:text-adam-text-primary h-3.5 w-3.5 transition-all duration-200 ${
                      dimensionsOpen ? 'rotate-180' : ''
                    }`}
                  />
                </CollapsibleTrigger>
                <CollapsibleContent className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0">
                  <div className="mt-3 flex flex-col gap-3">
                    {mainParameters.map((param) => (
                      <ParameterInput
                        key={param.name}
                        param={param}
                        handleCommit={handleCommit}
                      />
                    ))}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}
            {colorParameters.length > 0 && (
              <Collapsible
                open={colorsOpen}
                onOpenChange={setColorsOpen}
                className="border-adam-neutral-700/60 mt-3 border-t pt-3"
              >
                <CollapsibleTrigger
                  aria-label={`${colorsOpen ? 'Collapse' : 'Expand'} color parameters`}
                  className="group text-adam-text-primary flex w-full items-center justify-between gap-2 rounded-md py-1 text-xs font-semibold transition-colors focus:outline-hidden"
                >
                  <span className="flex items-center gap-2">
                    Colors
                    <span className="text-adam-neutral-400 text-[10px]">
                      {colorParameters.length}
                    </span>
                  </span>
                  <ChevronDown
                    className={`text-adam-neutral-400 group-hover:text-adam-text-primary h-3.5 w-3.5 transition-all duration-200 ${
                      colorsOpen ? 'rotate-180' : ''
                    }`}
                  />
                </CollapsibleTrigger>
                <CollapsibleContent className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0">
                  <div className="mt-3 flex flex-col gap-3">
                    {colorParameters.map((param) => (
                      <ParameterInput
                        key={param.name}
                        param={param}
                        handleCommit={handleCommit}
                      />
                    ))}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}
          </fieldset>
        </ScrollArea>
        <div className="border-adam-neutral-700 flex flex-col gap-4 border-t px-6 py-6">
          <div className="flex">
            <Button
              onClick={handleDownload}
              disabled={isDownloadDisabled}
              aria-label={`download ${downloadFormatLabel(selectedFormat)} file`}
              className="bg-adam-neutral-50 text-adam-neutral-800 hover:bg-adam-neutral-100 hover:text-adam-neutral-900 h-12 flex-1 rounded-r-none"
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
                  className="border-adam-neutral-300 bg-adam-neutral-50 text-adam-neutral-800 hover:bg-adam-neutral-100 hover:text-adam-neutral-900 h-12 w-12 rounded-l-none border-l p-0"
                >
                  <ChevronUp className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="bg-adam-neutral-800 w-64 border-none shadow-md"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedFormat('stl')}
                  disabled={!formatAvailable.stl}
                  className="text-adam-text-primary cursor-pointer"
                >
                  <span className="text-sm">.STL</span>
                  <span className="text-adam-text-primary/60 ml-3 text-xs">
                    3D Printing
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setSelectedFormat('step')}
                  disabled={!formatAvailable.step}
                  className="text-adam-text-primary cursor-pointer"
                >
                  <span className="text-sm">.STEP</span>
                  <span className="text-adam-text-primary/60 ml-3 text-xs">
                    3D CAD Exchange
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setSelectedFormat('scad')}
                  disabled={!formatAvailable.scad}
                  className="text-adam-text-primary cursor-pointer"
                >
                  <span className="text-sm">.SCAD</span>
                  <span className="text-adam-text-primary/60 ml-3 text-xs">
                    OpenSCAD Code
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setSelectedFormat('dxf')}
                  disabled={!formatAvailable.dxf}
                  className="text-adam-text-primary cursor-pointer"
                >
                  <span className="text-sm">.DXF</span>
                  <span className="text-adam-text-primary/60 ml-3 text-xs">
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
    </div>
  );
}
