import type { ThreeMfExporter } from '@/lib/openScadExportFormats';
import { exportOpenScadThreeMf } from '@/utils/openScadThreeMfExport';
import { useOpenSCAD } from '@/hooks/useOpenSCAD';
import { useCallback, useEffect, useState, useContext, useRef } from 'react';
import { ThreeScene } from '@/components/viewer/ThreeScene';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { BufferGeometry, Group } from 'three';
import { CircleAlert, Wrench } from 'lucide-react';
import {
  buildColoredGroupFromOff,
  buildColoredGroupFromPreparedOff,
  disposeColoredGroup,
} from '@/utils/coloredOffMesh';
import { Button } from '@/components/ui/button';
import { parseColoredOff } from '@/utils/offParser';
import {
  prepareOffParts,
  type PreparedOffPartsResult,
} from '@/utils/preparedOffParts';
import {
  extractFeatureEdgeTopology,
  type FeatureEdge,
} from '@/lib/featureEdgeTopology';
import { useConversation } from '@/contexts/ConversationContext';
import { submitChatText } from '@/lib/chatSubmitBridge';
import OpenSCADError from '@/lib/OpenSCADError';
import { openScadFixPrompt } from '@/lib/openScadFixPrompt';
import { hydrateOpenScadProjectAssets } from '@/lib/openScadProjectAssetStorage';
import { cn } from '@/lib/utils';
import { MeshFilesContext } from '@/contexts/MeshFilesContext';
import { createDXFProjectionCode } from '@/utils/dxfUtils';
import { DxfExporter } from '@/utils/downloadUtils';
import { OpenSCADFixModelPicker } from '@/components/viewer/OpenSCADFixModelPicker';
import {
  SourceMovePanel,
  type SelectedSourceMove,
} from '@/components/viewer/SourceMovePanel';
import { ActivityIndicator } from '@/components/brand';
import {
  getOpenScadEntrypoint,
  replaceOpenScadProjectFileContent,
  type OpenScadProject,
} from '@shared/openScadProject';

// Extract import() filenames from OpenSCAD code
function extractImportFilenames(code: string): string[] {
  const importRegex = /import\s*\(\s*"([^"]+)"\s*\)/g;
  const filenames: string[] = [];
  let match;
  while ((match = importRegex.exec(code)) !== null) {
    filenames.push(match[1]);
  }
  return filenames;
}

// Brand-fallback `color` arrives as a CSS hex string (e.g. "#00A6FF") since
// it's also handed to react-three-fiber's <meshStandardMaterial color>. The
// OFF builder wants a packed 0xRRGGBB number, so coerce here.
function parseHexColor(hex: string): number {
  const trimmed = hex.startsWith('#') ? hex.slice(1) : hex;
  const parsed = parseInt(trimmed, 16);
  return Number.isFinite(parsed) ? parsed : 0x00a6ff;
}

interface OpenSCADPreviewProps {
  project: OpenScadProject | null;
  color: string;
  onOutputChange?: (output: Blob | undefined) => void;
  onThreeMfExportChange?: (exporter: ThreeMfExporter | null) => void;
  onDxfExportChange?: (exporter: DxfExporter | null) => void;
  onSaveFile?: (path: string, content: string) => Promise<void>;
  fixError?: (error: OpenSCADError) => void;
  isMobile?: boolean;
  backgroundColor?: string;
}

export function OpenSCADPreview({
  project,
  color,
  onOutputChange,
  onDxfExportChange,
  onThreeMfExportChange,
  onSaveFile,
  fixError,
  isMobile,
  backgroundColor,
}: OpenSCADPreviewProps) {
  const {
    compileProject,
    exportProject,
    previewProjectColored,
    writeFile,
    isCompiling,
    output,
    offOutput,
    isError,
    error,
  } = useOpenSCAD();
  const { conversation } = useConversation();
  const [geometry, setGeometry] = useState<BufferGeometry | null>(null);
  const [coloredGroup, setColoredGroup] = useState<Group | null>(null);
  const [partGroup, setPartGroup] = useState<Group | null>(null);
  const [selectedSourceMove, setSelectedSourceMove] =
    useState<SelectedSourceMove | null>(null);
  const [partStatus, setPartStatus] = useState<
    PreparedOffPartsResult['status'] | null
  >(null);
  const [featureEdges, setFeatureEdges] = useState<FeatureEdge[]>([]);
  // Use context directly to avoid throwing if provider is not mounted (e.g. VisualCard)
  const meshFilesCtx = useContext(MeshFilesContext);
  // Track which files we've written to avoid re-writing unchanged blobs
  const writtenFilesRef = useRef<Map<string, Blob>>(new Map());
  // Hold on to the last colored group so its meshes' GPU resources can be
  // released when a new compile replaces it (or the component unmounts).
  const mountedGroupRef = useRef<Group | null>(null);
  const mountedPartGroupRef = useRef<Group | null>(null);
  // Same story for the STL-path BufferGeometry — every compile produces a
  // fresh one, and even when OFF wins the render the STL still parses, so
  // the previous geometry's VRAM must be released on replacement.
  const mountedGeometryRef = useRef<BufferGeometry | null>(null);
  // Capture the brand fallback color in a ref so the OFF-parse effect can
  // read the current value without listing `color` as a dependency —
  // otherwise every fallback-color change would rebuild the entire
  // per-color mesh group, which gets expensive for large models.
  const fallbackColorRef = useRef(color);
  useEffect(() => {
    fallbackColorRef.current = color;
  }, [color]);

  const handleFixError = useCallback(
    (compileError: OpenSCADError) => {
      if (fixError) {
        fixError(compileError);
        return;
      }
      if (!conversation.id) return;
      submitChatText(conversation.id, openScadFixPrompt(compileError));
    },
    [conversation.id, fixError],
  );
  const canFixWithAi = !!fixError || !!conversation.id;

  // Shared by preview compilation and on-demand exports so import()/surface()
  // assets are available in the OpenSCAD worker before either operation runs.
  const prepareMeshFiles = useCallback(
    async (projectValue: OpenScadProject) => {
      if (projectValue.assets?.length) {
        await hydrateOpenScadProjectAssets(
          projectValue,
          {
            userId: conversation.user_id,
            conversationId: conversation.id,
          },
          async (path, blob) => {
            const writtenBlob = writtenFilesRef.current.get(path);
            if (writtenBlob === blob) return;
            await writeFile(path, blob);
            writtenFilesRef.current.set(path, blob);
          },
        );
        return;
      }

      // Compatibility for artifacts created before explicit asset manifests.
      const entrypoint = getOpenScadEntrypoint(projectValue);
      const importedFiles = extractImportFilenames(entrypoint.content);

      if (!meshFilesCtx) return;

      for (const filename of importedFiles) {
        const meshContent = meshFilesCtx.getMeshFile(filename);
        const writtenBlob = writtenFilesRef.current.get(filename);
        const needsWrite =
          meshContent && (!writtenBlob || writtenBlob !== meshContent);

        if (needsWrite && meshContent) {
          await writeFile(filename, meshContent);
          writtenFilesRef.current.set(filename, meshContent);
        }
      }
    },
    [conversation.id, conversation.user_id, writeFile, meshFilesCtx],
  );

  // Recompile the preview whenever the current OpenSCAD project changes.
  useEffect(() => {
    if (!project) return;

    const compileWithMeshFiles = async () => {
      try {
        await prepareMeshFiles(project);
        await compileProject(project);
      } catch (err) {
        console.error('[OpenSCAD] Error preparing files for compilation:', err);
      }
    };

    compileWithMeshFiles();
  }, [project, compileProject, prepareMeshFiles]);

  // Export the captured complete project through the existing worker. A fresh
  // OFF avoids pairing a new source revision with a previous preview's colors.
  useEffect(() => {
    if (!onThreeMfExportChange) return;
    if (!project || isCompiling || isError) {
      onThreeMfExportChange(null);
      return;
    }
    let current = true;
    onThreeMfExportChange(async (format) => {
      await prepareMeshFiles(project);
      if (!current) throw new Error('The model changed. Retry the export.');
      const off = await exportProject(project, 'off');
      const title = project.entrypointPath.replace(/\.scad$/i, '') || 'model';
      const result = await exportOpenScadThreeMf(off, title, format);
      if (!current)
        throw new Error('The model changed during export. Retry the export.');
      return result;
    });
    return () => {
      current = false;
      onThreeMfExportChange(null);
    };
  }, [
    project,
    isCompiling,
    isError,
    exportProject,
    prepareMeshFiles,
    onThreeMfExportChange,
  ]);

  // Register a parent-owned DXF exporter for the current project. Only the
  // entrypoint is wrapped in the projection module; support files remain intact.
  useEffect(() => {
    if (!project || !onDxfExportChange) return;

    onDxfExportChange(async () => {
      await prepareMeshFiles(project);
      const entrypoint = getOpenScadEntrypoint(project);
      const projectionProject = replaceOpenScadProjectFileContent(
        project,
        project.entrypointPath,
        createDXFProjectionCode(entrypoint.content),
      );
      return exportProject(projectionProject, 'dxf');
    });

    return () => onDxfExportChange(null);
  }, [project, exportProject, onDxfExportChange, prepareMeshFiles]);

  useEffect(() => {
    onOutputChange?.(output);

    // Mirror the colored-group pattern: every path that clears geometry
    // state must first release the previous vertex buffers, otherwise
    // recompiles + no-output transitions leak VRAM the same way the group
    // path used to.
    const clearGeometry = () => {
      if (mountedGeometryRef.current) {
        mountedGeometryRef.current.dispose();
        mountedGeometryRef.current = null;
      }
      setGeometry(null);
    };

    if (output && output instanceof Blob) {
      let cancelled = false;
      output
        .arrayBuffer()
        .then((buffer) => {
          if (cancelled) return;
          const loader = new STLLoader();
          const geom = loader.parse(buffer);
          geom.center();
          geom.computeVertexNormals();
          if (mountedGeometryRef.current) mountedGeometryRef.current.dispose();
          mountedGeometryRef.current = geom;
          setGeometry(geom);
        })
        .catch((err) => {
          console.error('[OpenSCAD] Failed to parse STL preview:', err);
          if (!cancelled) clearGeometry();
        });
      return () => {
        cancelled = true;
      };
    } else {
      clearGeometry();
    }
  }, [output, onOutputChange]);

  useEffect(() => {
    let cancelled = false;

    // Centralize the "clear colored group" path so the previous group's GPU
    // resources are always released before we drop the reference, no matter
    // which branch fires (no-OFF, parse error, empty-after-filtering).
    const clearColoredGroup = () => {
      if (mountedGroupRef.current) {
        disposeColoredGroup(mountedGroupRef.current);
        mountedGroupRef.current = null;
      }
      setColoredGroup(null);
      if (mountedPartGroupRef.current) {
        disposeColoredGroup(mountedPartGroupRef.current);
        mountedPartGroupRef.current = null;
      }
      setPartGroup(null);
      setPartStatus(null);
      setFeatureEdges([]);
    };

    if (!(offOutput instanceof Blob)) {
      clearColoredGroup();
      return;
    }

    offOutput
      .text()
      .then((text) => {
        if (cancelled) return;

        const fallback = parseHexColor(fallbackColorRef.current);
        const parsed = parseColoredOff(text);
        const group = buildColoredGroupFromOff(text, fallback, parsed);
        // Source-backed geometry: never infer a part from face colors.
        // This synchronous legacy preview stays responsive on large OFF results
        // by skipping the more expensive connectivity/snap analysis.
        let nextPartGroup: Group | null = null;
        let nextPartStatus: PreparedOffPartsResult['status'] = 'too-complex';
        let nextFeatureEdges: FeatureEdge[] = [];
        if (parsed.faces.length <= 50_000) {
          try {
            nextFeatureEdges = extractFeatureEdgeTopology(parsed).edges;
            const analysis = prepareOffParts(parsed);
            nextPartStatus = analysis.status;
            if (analysis.status === 'available') {
              const result = new Group();
              const parts: Group[] = [];
              for (const part of analysis.parts) {
                const partVisual = buildColoredGroupFromPreparedOff(
                  part.mesh,
                  fallback,
                );
                if (!partVisual) continue;
                Object.assign(partVisual.userData, {
                  index: part.index,
                  center: part.center,
                  triangleCount: part.triangleCount,
                  closed: part.closed,
                });
                parts.push(partVisual);
                result.add(partVisual);
              }
              if (parts.length > 1) {
                result.userData.parts = parts;
                nextPartGroup = result;
              } else {
                disposeColoredGroup(result);
                nextPartStatus = 'single-component';
              }
            }
          } catch (error) {
            console.warn(
              '[OpenSCAD] Connected component analysis unavailable:',
              error,
            );
            nextPartStatus = 'too-complex';
          }
        }
        if (cancelled) {
          if (group) disposeColoredGroup(group);
          if (nextPartGroup) disposeColoredGroup(nextPartGroup);
          return;
        }
        if (mountedPartGroupRef.current) {
          disposeColoredGroup(mountedPartGroupRef.current);
        }
        mountedPartGroupRef.current = nextPartGroup;
        setPartGroup(nextPartGroup);
        setPartStatus(nextPartStatus);
        setFeatureEdges(nextFeatureEdges);

        // If every face was rejected (malformed OFF, empty mesh, etc.) the
        // helper returns null — leave coloredGroup null so the render gate
        // falls back to the single-color STL path instead of drawing nothing.
        if (!group) {
          if (!cancelled) clearColoredGroup();
          return;
        }

        // Release the previous group's GPU resources before swapping it in.
        if (mountedGroupRef.current)
          disposeColoredGroup(mountedGroupRef.current);
        mountedGroupRef.current = group;
        setColoredGroup(group);
      })
      .catch((err) => {
        console.error('[OpenSCAD] Failed to parse OFF preview:', err);
        if (!cancelled) clearColoredGroup();
      });

    return () => {
      cancelled = true;
    };
  }, [offOutput]);

  // Release the last mounted group's and geometry's GPU resources on unmount.
  useEffect(() => {
    return () => {
      if (mountedGroupRef.current) {
        disposeColoredGroup(mountedGroupRef.current);
        mountedGroupRef.current = null;
      }
      if (mountedPartGroupRef.current) {
        disposeColoredGroup(mountedPartGroupRef.current);
        mountedPartGroupRef.current = null;
      }
      if (mountedGeometryRef.current) {
        mountedGeometryRef.current.dispose();
        mountedGeometryRef.current = null;
      }
    };
  }, []);

  return (
    <div className="bg-adam-neutral-700/50 relative flex h-full w-full flex-col transition-all duration-300 ease-in-out">
      <div className="relative min-h-0 w-full flex-1">
        {geometry || coloredGroup ? (
          <div className="h-full w-full">
            <ThreeScene
              geometry={geometry}
              coloredGroup={coloredGroup}
              partGroup={partGroup}
              partStatus={partStatus}
              featureEdges={featureEdges}
              visualEditAllowed
              onPartMoveChange={setSelectedSourceMove}
              color={color}
              isMobile={isMobile}
              backgroundColor={backgroundColor}
            />
          </div>
        ) : (
          <>
            {isError && (
              <div className="flex h-full items-center justify-center">
                <FixWithAIButton
                  error={error}
                  fixError={canFixWithAi ? handleFixError : undefined}
                />
              </div>
            )}
          </>
        )}
        {isCompiling && (
          <div className="bg-adam-neutral-700/30 absolute inset-0 flex items-center justify-center backdrop-blur-xs">
            <ActivityIndicator label="Compiling OpenSCAD model" size="lg" />
          </div>
        )}
      </div>
      {project &&
        partGroup &&
        partStatus === 'available' &&
        selectedSourceMove &&
        offOutput instanceof Blob &&
        onSaveFile && (
          <div className="max-h-44 shrink-0 overflow-y-auto">
            <SourceMovePanel
              project={project}
              offOutput={offOutput}
              selected={selectedSourceMove}
              partCount={
                (partGroup.userData.parts as unknown[] | undefined)?.length ?? 0
              }
              isCompiling={isCompiling}
              previewProjectColored={previewProjectColored}
              onApplySourceMove={onSaveFile}
            />
          </div>
        )}
    </div>
  );
}

// Alias for backwards compatibility (ViewerSection imports OpenSCADViewer)
export { OpenSCADPreview as OpenSCADViewer };

function compileErrorDetail(error?: OpenSCADError | Error): string | null {
  if (!error) return null;
  if ('stdErr' in error && Array.isArray(error.stdErr)) {
    const lines = error.stdErr
      .filter(
        (line): line is string => typeof line === 'string' && !!line.trim(),
      )
      .slice(-2);
    if (lines.length > 0) return lines.join(' ');
  }
  return error.message || error.name || null;
}

function FixWithAIButton({
  error,
  fixError,
}: {
  error?: OpenSCADError | Error;
  fixError?: (error: OpenSCADError) => void;
}) {
  const detail = compileErrorDetail(error);

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-6">
      <div className="flex flex-col items-center gap-3">
        <div className="relative">
          <div className="bg-adam-blue/20 absolute inset-0 animate-ping rounded-full" />
          <CircleAlert className="text-adam-blue h-8 w-8" />
        </div>
        <div className="text-center">
          <p className="text-adam-blue text-sm font-medium">
            Error Compiling Model
          </p>
          <p className="text-adam-text-primary/60 mt-1 text-xs">
            Brepia encountered an error while compiling
          </p>
          {detail && (
            <p className="text-adam-text-primary/50 mx-auto mt-2 max-w-md text-xs wrap-break-word">
              {detail}
            </p>
          )}
        </div>
      </div>
      {fixError && error && error.name === 'OpenSCADError' && (
        <>
          <OpenSCADFixModelPicker />
          <Button
            variant="ghost"
            className={cn(
              'group relative flex items-center gap-2 rounded-lg border',
              'from-adam-blue/20 to-adam-neutral-800/70 bg-linear-to-br p-3',
              'border-adam-blue/30 text-adam-text-primary',
              'transition-all duration-300 ease-in-out',
              'hover:border-adam-blue/70 hover:bg-adam-blue/50 hover:text-white',
              'hover:shadow-[0_0_25px_rgba(249,115,184,0.4)]',
              'focus:ring-adam-blue/30 focus:ring-2 focus:outline-hidden',
            )}
            onClick={() => {
              // error crosses the worker boundary as a plain object, so
              // instanceof OpenSCADError won't narrow — check the name
              // discriminator and narrow via a local type guard instead of
              // a cast.
              const isOpenSCADError = (e: unknown): e is OpenSCADError =>
                !!e &&
                typeof e === 'object' &&
                'name' in e &&
                e.name === 'OpenSCADError';
              if (isOpenSCADError(error)) fixError?.(error);
            }}
          >
            <div className="from-adam-blue/20 absolute inset-0 rounded-lg bg-linear-to-br to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
            <Wrench className="h-4 w-4 transition-transform duration-300 group-hover:rotate-12" />
            <span className="relative text-sm font-medium">Fix with AI</span>
          </Button>
        </>
      )}
    </div>
  );
}
