import { MeshImagePreview } from '@/components/viewer/MeshImagePreview';
import { StreamingCodeBlock } from '@/components/chat/StreamingCodeBlock';
import { ChatReasoning } from '@/components/chat/ChatReasoning';
import { UserAvatar } from '@/components/chat/UserAvatar';
import { ActivityIndicator, BrepiaMark } from '@/components/brand';
import { ProviderLogo } from '@/components/ProviderLogo';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { CREATIVE_MODELS } from '@/lib/utils';
import { buildAiTurnProvenanceLines } from '@/lib/aiTurnProvenanceDisplay';
import { useSelectableParametricModelCatalog } from '@/hooks/useParametricModelCatalog';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { usePreview } from '@/hooks/usePreview';
import { pngDataUrlToBlob } from '@/utils/pngDataUrlToBlob';
import { useInspectionPreview } from '@/hooks/useInspectionPreview';
import { shouldShowCadAssistantText } from '@/lib/cadChatTextVisibility';
import { useAuth } from '@/contexts/AuthContext';
import { useImageData } from '@/hooks/useImageData';
import { useMeshData } from '@/hooks/useMeshData';
import { generatePreview, generateColoredPreview } from '@/utils/meshUtils';
import { previewScadColoredViaToolWorker } from '@/worker/toolWorker';
import type { ChatMessage } from '@/lib/aiMessages';
import type { ParametricArtifact } from '@shared/types';
import type { TreeNode } from '@shared/Tree';
import {
  cleanAssistantText,
  getParametricArtifactEntrypointCode,
  isParametricArtifact,
} from '@shared/parametricParts';
import { imageIdFromFilename } from '@shared/imageRefs';
import type React from 'react';
import {
  Box,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  History,
  Pencil,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Streamdown } from 'streamdown';
import type { Model } from '@shared/types';
import type { ModelConfig } from '@/types/misc';
import { useConversation } from '@/contexts/ConversationContext';
import { shouldShowProcessingStatus } from '@/components/chat/processingStatus';

type MessageBubbleProps = {
  message: TreeNode<ChatMessage>;
  isLoading: boolean;
  isLastMessage?: boolean;
  currentModel?: Model;
  onSelectLeaf?: (messageId: string) => void;
  onEditUserText?: (message: ChatMessage, text: string) => void;
  onViewArtifact?: (artifact: ParametricArtifact) => void;
  onViewMesh?: (meshId: string) => void;
  onChangeRating?: (rating: number) => void;
  onRetry?: (model: Model) => void;
  onRestore?: () => void;
};

function ProcessingStatus() {
  return (
    <div
      className="text-adam-text-secondary flex min-h-9 items-center gap-2 text-sm"
      role="status"
      aria-live="polite"
    >
      <span
        className="bg-adam-blue h-2 w-2 shrink-0 animate-pulse rounded-full"
        aria-hidden="true"
      />
      <span>Brepia is processing your request…</span>
    </div>
  );
}

export function MessageBubble(props: MessageBubbleProps) {
  if (props.message.role === 'user') {
    const showProcessingStatus = shouldShowProcessingStatus({
      isLoading: props.isLoading,
      isLastMessage: props.isLastMessage === true,
      hasVisibleProgress: false,
    });

    return (
      <>
        <UserBubble {...props} />
        {showProcessingStatus ? (
          <div className="flex max-w-full min-w-0 justify-start overflow-hidden">
            <div className="mt-1 mr-2 shrink-0">
              <Avatar className="border-adam-neutral-700 bg-adam-neutral-950 flex h-9 w-9 items-center justify-center border p-1.5">
                <BrepiaMark title="Brepia" className="h-full w-full" />
              </Avatar>
            </div>
            <ProcessingStatus />
          </div>
        ) : null}
      </>
    );
  }

  return <AssistantBubble {...props} />;
}

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === 'object' && value !== null;
}

function getStringField(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === 'string' ? field : undefined;
}

function getStreamingParametricEntrypointCode(value: unknown): string {
  if (!isRecord(value) || !isRecord(value.project)) return '';
  const entrypointPath = value.project.entrypointPath;
  const files = value.project.files;
  if (typeof entrypointPath !== 'string' || !Array.isArray(files)) return '';
  for (const file of files) {
    if (!isRecord(file)) continue;
    if (file.path === entrypointPath && typeof file.content === 'string') {
      return file.content;
    }
  }
  return '';
}

function answerUserMessageText(
  part: ChatMessage['parts'][number],
): string | undefined {
  if (part.type !== 'tool-answer_user') return undefined;

  const message =
    part.state === 'output-available'
      ? part.output.message
      : part.state === 'input-streaming' || part.state === 'input-available'
        ? getStringField(part.input, 'message')
        : undefined;
  const cleaned = message ? cleanAssistantText(message).trim() : '';
  return cleaned || undefined;
}

/**
 * Renders a user-attached image by downloading it from the private `images`
 * bucket (via {@link useImageData}) rather than trusting the part's `url`.
 * The persisted `url` is only a storage reference — the bucket is private, so
 * a direct `<img src>` against it would 404. The image id comes from the file
 * part's `filename` (`${id}.png`).
 */
function UploadedImage({ id, alt }: { id: string; alt: string }) {
  const {
    data: { isError: isDataError },
    url: { data, isError: isUrlError },
  } = useImageData(id);

  if (data?.url) {
    return (
      <img
        src={data.url}
        alt={alt}
        className="h-20 w-20 rounded-lg object-cover"
      />
    );
  }

  return (
    <div className="bg-adam-neutral-900 flex h-20 w-20 items-center justify-center rounded-lg">
      {isDataError || isUrlError ? (
        <X className="text-adam-text-secondary h-5 w-5" />
      ) : (
        <ActivityIndicator
          label="Loading image"
          size="sm"
          dotClassName="bg-adam-text-secondary"
        />
      )}
    </div>
  );
}

function UserBubble({
  message,
  isLoading,
  onSelectLeaf,
  onEditUserText,
}: MessageBubbleProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const text = useMemo(
    () =>
      message.parts
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join(''),
    [message.parts],
  );
  const [input, setInput] = useState(text);

  const imageParts = useMemo(
    () =>
      message.parts.filter(
        (p): p is Extract<(typeof message.parts)[number], { type: 'file' }> =>
          p.type === 'file' &&
          typeof p.mediaType === 'string' &&
          p.mediaType.startsWith('image/'),
      ),
    [message],
  );
  const meshContextParts = useMemo(
    () =>
      message.parts.filter(
        (
          p,
        ): p is Extract<
          (typeof message.parts)[number],
          { type: 'data-mesh-context' }
        > => p.type === 'data-mesh-context',
      ),
    [message],
  );
  const meshPreferencesParts = useMemo(
    () =>
      message.parts.filter(
        (
          p,
        ): p is Extract<
          (typeof message.parts)[number],
          { type: 'data-mesh-preferences' }
        > => p.type === 'data-mesh-preferences',
      ),
    [message],
  );

  const branchIndex = message.siblings.findIndex((b) => b.id === message.id);
  const leafNodes = useMemo(
    () =>
      message.siblings.map((branch) => {
        let current = branch;
        while (current.children.length > 0) current = current.children[0];
        return current;
      }),
    [message.siblings],
  );

  const handleEdit = () => {
    onEditUserText?.(message, input);
    setIsEditing(false);
  };
  const handleCancel = () => {
    setInput(text);
    setIsEditing(false);
  };
  const handleCopy = () => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopied(true);
  };
  const handleMouseEnter = () => {
    setHovering(true);
    if (textareaRef.current) textareaRef.current.focus();
  };
  const handleMouseLeave = () => {
    setHovering(false);
    setCopied(false);
  };

  const hasAttachments = imageParts.length > 0 || meshContextParts.length > 0;
  const hasBubble = isEditing || text.length > 0;
  const showActions =
    (hovering &&
      (onEditUserText ||
        text ||
        (onSelectLeaf && message.siblings.length > 1))) ||
    isEditing;

  return (
    <div className="flex w-full max-w-full min-w-0 justify-start">
      <div className="mt-1 mr-2">
        <UserAvatar className="border-adam-neutral-700 bg-adam-neutral-950 h-9 w-9 border p-0" />
      </div>
      <div
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className="relative flex flex-col gap-1"
      >
        {hasAttachments ? (
          <div className="flex flex-wrap gap-1">
            {imageParts.map((part, index) => {
              // Legacy/freshly-streamed parts may still carry an inline data
              // URL — render those directly. Everything else is a storage
              // reference resolved by image id (see UploadedImage).
              const id = imageIdFromFilename(part.filename);
              if (part.url?.startsWith('data:') || !id) {
                return (
                  <img
                    key={`img-${index}`}
                    src={part.url}
                    alt={part.filename ?? 'Uploaded image'}
                    className="h-20 w-20 rounded-lg object-cover"
                  />
                );
              }
              return (
                <UploadedImage
                  key={`img-${index}`}
                  id={id}
                  alt={part.filename ?? 'Uploaded image'}
                />
              );
            })}
            {meshContextParts.map((part, index) => (
              <MeshContextChip
                key={`mesh-${index}`}
                meshId={part.data.meshId}
                filename={part.data.filename}
                fileType={part.data.fileType}
              />
            ))}
          </div>
        ) : null}

        {meshPreferencesParts.map((part, index) => (
          <span
            key={`pref-${index}`}
            className="bg-adam-neutral-800 text-adam-text-secondary w-fit rounded-full px-2 py-1 text-xs"
          >
            {part.data.topology} · {part.data.polygonCount.toLocaleString()}{' '}
            polys
          </span>
        ))}

        {hasBubble && (
          <div
            className={cn(
              'relative grid w-fit rounded-lg text-white',
              (hovering || hasAttachments) && 'bg-adam-neutral-800',
            )}
          >
            {isEditing && (
              <Textarea
                value={input}
                ref={textareaRef}
                onChange={(e) => setInput(e.target.value)}
                className="bg-adam-neutral-800 block h-auto min-h-0 w-full resize-none overflow-hidden border-none px-3 py-2 text-sm wrap-break-word whitespace-pre-line sm:px-4"
                rows={1}
                style={{ gridArea: '1 / -1' }}
              />
            )}
            <div
              className={cn(
                'pointer-events-none col-start-1 row-start-1 overflow-hidden px-3 py-2 text-sm wrap-break-word whitespace-pre-wrap sm:px-4',
                isEditing ? 'opacity-0' : '',
              )}
            >
              <span>{isEditing ? input : text}</span>
              <br />
            </div>
          </div>
        )}

        {showActions && (
          <div className="border-adam-neutral-700 bg-adam-bg-secondary-dark absolute right-2 -bottom-6 flex items-center gap-0.5 rounded-sm border p-0.5">
            {!isEditing ? (
              <>
                {onEditUserText && (
                  <>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(
                            'h-6 w-6 rounded-sm p-0',
                            isLoading
                              ? 'cursor-not-allowed opacity-50'
                              : 'hover:bg-adam-neutral-800',
                          )}
                          disabled={isLoading}
                          onClick={() => setIsEditing(true)}
                        >
                          <Pencil className="text-adam-neutral-100 h-3 w-3 p-0" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>Edit</TooltipContent>
                    </Tooltip>
                    <Separator
                      orientation="vertical"
                      className="bg-adam-neutral-700 h-4"
                    />
                  </>
                )}
                {text && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="hover:bg-adam-neutral-800 h-6 w-6 rounded-sm p-0"
                        onClick={handleCopy}
                      >
                        {copied ? (
                          <Check className="text-adam-neutral-100 h-3 w-3 p-0" />
                        ) : (
                          <Copy className="text-adam-neutral-100 h-3 w-3 p-0" />
                        )}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Copy Prompt</TooltipContent>
                  </Tooltip>
                )}
                {onSelectLeaf && message.siblings.length > 1 && (
                  <>
                    <Separator
                      orientation="vertical"
                      className="bg-adam-neutral-700 h-4"
                    />
                    <BranchNavigation
                      branchCount={message.siblings.length}
                      branchIndex={branchIndex}
                      isLoading={isLoading}
                      onPrev={() => onSelectLeaf(leafNodes[branchIndex - 1].id)}
                      onNext={() => onSelectLeaf(leafNodes[branchIndex + 1].id)}
                    />
                  </>
                )}
              </>
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={handleEdit}
                  className="hover:bg-adam-blue h-6 w-6 rounded-sm p-0"
                >
                  <Check className="text-adam-neutral-100 h-3 w-3 p-0" />
                </Button>
                <Separator
                  orientation="vertical"
                  className="bg-adam-neutral-700 h-4"
                />
                <Button
                  variant="ghost"
                  size="icon"
                  className="hover:bg-adam-neutral-800 h-6 w-6 rounded-sm p-0"
                  onClick={handleCancel}
                >
                  <X className="text-adam-neutral-100 h-3 w-3 p-0" />
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function AssistantBubble({
  message,
  isLoading,
  isLastMessage = false,
  currentModel,
  onSelectLeaf,
  onViewArtifact,
  onViewMesh,
  onChangeRating,
  onRetry,
  onRestore,
}: MessageBubbleProps) {
  const { conversation } = useConversation();
  const { models: parametricOptions } = useSelectableParametricModelCatalog();
  const modelOptions =
    conversation.type === 'creative' ? CREATIVE_MODELS : parametricOptions;
  const provenanceLines = useMemo(
    () =>
      buildAiTurnProvenanceLines({
        metadata: message.metadata,
        conversationType: conversation.type,
        aiModels: parametricOptions,
        meshModels: CREATIVE_MODELS,
      }),
    [conversation.type, message.metadata, parametricOptions],
  );
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const lastParametricBuildIndex = useMemo(() => {
    if (conversation.type !== 'parametric') return -1;
    let buildIndex = -1;
    message.parts.forEach((part, index) => {
      if (part.type === 'tool-build_parametric_model') buildIndex = index;
    });
    return buildIndex;
  }, [conversation.type, message.parts]);

  const text = useMemo(
    () =>
      message.parts
        .filter(
          (
            p,
            index,
          ): p is Extract<(typeof message.parts)[number], { type: 'text' }> =>
            p.type === 'text' &&
            shouldShowCadAssistantText(
              conversation.type,
              lastParametricBuildIndex,
              index,
            ),
        )
        .map((p) => cleanAssistantText(p.text))
        .filter((visibleText) => !!visibleText)
        .join(''),
    [conversation.type, lastParametricBuildIndex, message],
  );
  const answerText = useMemo(
    () => message.parts.map(answerUserMessageText).filter(Boolean).join(''),
    [message.parts],
  );
  const copyText = answerText || text;
  const hasAnswerUserMessage = useMemo(
    () => message.parts.some((part) => !!answerUserMessageText(part)?.trim()),
    [message.parts],
  );
  const hasVisibleProgress = useMemo(
    () =>
      message.parts.some((part, index) => {
        if (part.type === 'reasoning') return Boolean(part.text.trim());
        if (part.type === 'text') {
          if (
            !shouldShowCadAssistantText(
              conversation.type,
              lastParametricBuildIndex,
              index,
            )
          ) {
            return false;
          }
          return (
            !hasAnswerUserMessage &&
            Boolean(cleanAssistantText(part.text).trim())
          );
        }
        if (part.type === 'tool-answer_user') {
          return Boolean(answerUserMessageText(part)?.trim());
        }
        return (
          part.type === 'tool-build_parametric_model' ||
          part.type === 'tool-create_mesh'
        );
      }),
    [
      conversation.type,
      hasAnswerUserMessage,
      lastParametricBuildIndex,
      message.parts,
    ],
  );
  const showProcessingStatus = shouldShowProcessingStatus({
    isLoading,
    isLastMessage,
    hasVisibleProgress,
  });
  const branchIndex = message.siblings.findIndex((b) => b.id === message.id);
  const leafNodes = useMemo(
    () =>
      message.siblings.map((branch) => {
        let current = branch;
        while (current.children.length > 0) current = current.children[0];
        return current;
      }),
    [message.siblings],
  );

  const toggleTool = (index: number) => {
    setExpandedTools((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  return (
    <div className="flex max-w-full min-w-0 justify-start overflow-hidden">
      <div className="mt-1 mr-2 shrink-0">
        <Avatar className="border-adam-neutral-700 bg-adam-neutral-950 flex h-9 w-9 items-center justify-center border p-1.5">
          <BrepiaMark title="Brepia" className="h-full w-full" />
        </Avatar>
      </div>
      <div className="flex max-w-[calc(100%-3rem)] min-w-0 flex-1 flex-col gap-2">
        {showProcessingStatus && <ProcessingStatus />}
        {message.parts.map((part, index) => {
          if (part.type === 'text') {
            if (
              !shouldShowCadAssistantText(
                conversation.type,
                lastParametricBuildIndex,
                index,
              )
            ) {
              return null;
            }
            const visibleText = cleanAssistantText(part.text);
            if (hasAnswerUserMessage || !visibleText) {
              return null;
            }
            return (
              <div
                key={index}
                className="chat-markdown bg-adam-neutral-800 text-adam-text-primary max-w-full min-w-0 overflow-hidden rounded-lg px-3 py-2 text-sm"
              >
                <Streamdown parseIncompleteMarkdown>{visibleText}</Streamdown>
              </div>
            );
          }

          if (part.type === 'reasoning') {
            if (!part.text) return null;
            // Brepia-tailored wrapper around ai-elements' Reasoning primitive
            // — adds a capped-height scroll body with auto-pin-to-bottom
            // while the model is still streaming reasoning tokens.
            return (
              <ChatReasoning
                key={index}
                text={part.text}
                isStreaming={part.state === 'streaming'}
              />
            );
          }

          if (part.type === 'tool-build_parametric_model') {
            if (index !== lastParametricBuildIndex) return null;
            const artifact =
              part.state !== 'input-streaming' &&
              isParametricArtifact(part.input)
                ? part.input
                : undefined;
            // While the model is mid-stream, render the SCAD code in a
            // typewriter-style block so the user sees something happening
            // (matches legacy AssistantMessage's StreamingCodeBlock branch).
            // `part.input` is a partial object during streaming — pull off
            // whatever `code` has arrived so far.
            const partialCode =
              part.state === 'input-streaming'
                ? getStreamingParametricEntrypointCode(part.input)
                : '';
            const artifactCode = artifact
              ? getParametricArtifactEntrypointCode(artifact)
              : '';
            if (part.state === 'input-streaming') {
              return (
                <StreamingCodeBlock
                  key={index}
                  code={partialCode}
                  isStreaming={true}
                />
              );
            }

            const isOpen = expandedTools.has(index);
            // Once the tool's compile finishes (`output-available`), the
            // canonical preview at `images/{user}/{conv}/preview-{toolCallId}`
            // is either already uploaded (happy path) or about to be
            // generated client-side by `usePreview` — either way the
            // thumbnail keys off `toolCallId` and the artifact's `code`.
            const showThumbnail =
              index === lastParametricBuildIndex &&
              part.state === 'output-available' &&
              !!artifact;
            const inspectionUploaded =
              part.state === 'output-available' &&
              isRecord(part.output) &&
              isRecord(part.output.inspection) &&
              part.output.inspection.imageAttached === true;
            return (
              <ToolBlock
                key={index}
                icon={<Box className="h-4 w-4" />}
                title={
                  part.state === 'output-error'
                    ? 'CAD generation failed'
                    : artifact
                      ? artifact.title
                      : 'Building CAD...'
                }
                loading={part.state === 'input-available'}
                expanded={isOpen}
                onToggle={() => toggleTool(index)}
                onPrimary={
                  artifact ? () => onViewArtifact?.(artifact) : undefined
                }
                previewBody={
                  showThumbnail && artifact ? (
                    <>
                      <button
                        type="button"
                        className="block w-full"
                        onClick={() => onViewArtifact?.(artifact)}
                      >
                        <ParametricImagePreview
                          toolCallId={part.toolCallId}
                          project={artifact.project}
                        />
                      </button>
                      <InspectionEvidencePanel
                        toolCallId={part.toolCallId}
                        imageAttached={inspectionUploaded}
                        outputMessage={getStringField(part.output, 'message')}
                      />
                    </>
                  ) : null
                }
              >
                {part.state === 'output-error' ? (
                  <div className="border-adam-neutral-700 border-b p-3 text-xs text-red-300">
                    {part.errorText}
                  </div>
                ) : null}
                {artifactCode ? (
                  <ScrollArea className="h-80 w-full">
                    <pre className="text-adam-neutral-200 m-0 p-3 text-xs wrap-break-word whitespace-pre-wrap">
                      <code>{artifactCode}</code>
                    </pre>
                  </ScrollArea>
                ) : null}
              </ToolBlock>
            );
          }

          if (part.type === 'tool-answer_user') {
            const answerMessage = answerUserMessageText(part) ?? '';
            if (!answerMessage.trim()) return null;
            return (
              <div
                key={index}
                className="chat-markdown bg-adam-neutral-800 text-adam-text-primary max-w-full min-w-0 overflow-hidden rounded-lg px-3 py-2 text-sm"
              >
                <Streamdown parseIncompleteMarkdown>{answerMessage}</Streamdown>
              </div>
            );
          }

          if (part.type === 'tool-create_mesh') {
            const output =
              part.state === 'output-available' ? part.output : undefined;
            const meshId = output?.id;
            return (
              <MeshToolBlock
                key={index}
                state={part.state}
                meshId={meshId}
                expanded={expandedTools.has(index)}
                onToggle={() => toggleTool(index)}
                onViewMesh={onViewMesh}
              />
            );
          }

          return null;
        })}

        {!(isLoading && isLastMessage) && provenanceLines.length > 0 ? (
          <div
            className="text-adam-text-tertiary flex min-w-0 flex-col gap-0.5 text-[10px] leading-4"
            aria-label="AI turn provenance"
          >
            {provenanceLines.map((line) => (
              <span key={line} className="wrap-break-word">
                {line}
              </span>
            ))}
          </div>
        ) : null}

        {/* Suppress the rating/retry/copy/restore strip while the latest
            assistant message is still streaming — those controls don't
            make sense on a half-rendered response. Older messages keep
            their controls even during a new stream. */}
        {!(isLoading && isLastMessage) && (
          <div className="flex flex-wrap items-center gap-1 gap-y-2">
            {onChangeRating && (
              <div className="flex items-center">
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => onChangeRating(message.rating === 1 ? 0 : 1)}
                  className="h-6 w-6 rounded-lg rounded-r-none border-r-0 p-0 pl-0.5"
                  aria-label="Thumbs up"
                >
                  <ThumbsUp
                    className={cn(
                      'h-3 w-3',
                      message.rating === 1
                        ? 'text-adam-blue'
                        : 'text-adam-neutral-100',
                    )}
                  />
                </Button>
                <Separator
                  orientation="vertical"
                  className="bg-adam-neutral-700 h-6"
                />
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => onChangeRating(message.rating === -1 ? 0 : -1)}
                  className="h-6 w-6 rounded-lg rounded-l-none border-l-0 p-0 pr-0.5"
                  aria-label="Thumbs down"
                >
                  <ThumbsDown
                    className={cn(
                      'h-3 w-3',
                      message.rating === -1
                        ? 'text-adam-blue'
                        : 'text-adam-neutral-100',
                    )}
                  />
                </Button>
              </div>
            )}

            {copyText && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-6 w-6 rounded-lg p-0"
                    onClick={() => navigator.clipboard.writeText(copyText)}
                    aria-label="Copy"
                  >
                    <Copy className="text-adam-neutral-100 h-3 w-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Copy</TooltipContent>
              </Tooltip>
            )}

            {onRestore && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={onRestore}
                    disabled={isLoading}
                    className="h-6 w-6 rounded-lg p-0"
                    aria-label="Restore this version"
                  >
                    <History className="text-adam-neutral-100 h-3 w-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Restore</TooltipContent>
              </Tooltip>
            )}

            {onRetry && message.parent_message_id && (
              <div className="flex items-center">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="icon"
                      variant="outline"
                      onClick={() =>
                        currentModel ? onRetry(currentModel) : undefined
                      }
                      disabled={isLoading || !currentModel}
                      className={cn(
                        'h-6 w-6 rounded-lg p-0',
                        modelOptions.length > 1 && 'rounded-r-none border-r-0',
                      )}
                      aria-label="Retry"
                    >
                      <RefreshCw className="text-adam-neutral-100 h-3 w-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Retry</TooltipContent>
                </Tooltip>
                {modelOptions.length > 1 && (
                  <RetryModelDropdown
                    modelOptions={modelOptions}
                    selectedModelId={
                      (message.metadata?.model as Model | undefined) ??
                      currentModel
                    }
                    onRetry={onRetry}
                    disabled={isLoading}
                  />
                )}
              </div>
            )}

            {onSelectLeaf && message.siblings.length > 1 && (
              <div className="border-adam-neutral-700 bg-adam-bg-secondary-dark flex h-6 items-center gap-0.5 rounded-lg border">
                <BranchNavigation
                  branchCount={message.siblings.length}
                  branchIndex={branchIndex}
                  isLoading={isLoading}
                  onPrev={() => onSelectLeaf(leafNodes[branchIndex - 1].id)}
                  onNext={() => onSelectLeaf(leafNodes[branchIndex + 1].id)}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Retry-with-another-model dropdown. Trigger shows the model that
 * produced THIS message (so the user can see what they're swapping
 * away from) with a chevron that rotates when the menu opens. Matches
 * the legacy `RetryModelSelector` shape.
 */
function RetryModelDropdown({
  modelOptions,
  selectedModelId,
  onRetry,
  disabled,
}: {
  modelOptions: ModelConfig[];
  selectedModelId: Model | undefined;
  onRetry: (model: Model) => void;
  disabled: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const selectedModel =
    modelOptions.find(
      (option) =>
        option.id === (selectedModelId as ModelConfig | undefined)?.id,
    ) ??
    (selectedModelId as ModelConfig | undefined) ??
    modelOptions[0];
  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          disabled={disabled}
          className={cn(
            'text-adam-text-primary h-6 w-fit gap-1 rounded-lg rounded-l-none px-2 text-xs',
            isOpen && 'bg-adam-neutral-800',
          )}
          aria-label="Retry with another model"
        >
          <span>{selectedModel.name}</span>
          <ChevronDown
            className={cn(
              'h-3 w-3 transition-transform duration-100',
              isOpen && 'rotate-180',
            )}
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="border-adam-neutral-700 bg-adam-neutral-800 max-h-[min(300px,var(--radix-dropdown-menu-content-available-height))] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border p-1"
      >
        {modelOptions.map((option) => (
          <DropdownMenuItem
            key={option.id}
            className="bg-adam-neutral-800 text-adam-text-primary hover:bg-adam-neutral-700 focus:bg-adam-bg-secondary-dark cursor-pointer rounded-md px-2 py-2 text-xs"
            onClick={() => {
              onRetry(option.id);
              setIsOpen(false);
            }}
          >
            <div className="flex w-full items-start gap-2.5">
              <ProviderLogo
                provider={option.provider}
                className="text-adam-text-primary mt-px h-3.5 w-3.5"
              />
              <div className="min-w-0 flex-1">
                <span className="font-medium">{option.name}</span>
                {option.description && (
                  <p className="mt-0.5 text-[11px] leading-4 text-gray-400">
                    {option.description}
                  </p>
                )}
              </div>
              {option.id === selectedModel.id && (
                <Check className="mt-px h-3.5 w-3.5 shrink-0" />
              )}
            </div>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BranchNavigation({
  branchCount,
  branchIndex,
  isLoading,
  onPrev,
  onNext,
}: {
  branchCount: number;
  branchIndex: number;
  isLoading: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        disabled={branchIndex === 0 || isLoading}
        className="hover:bg-adam-neutral-800 h-6 w-6 rounded-sm p-0"
        onClick={onPrev}
      >
        <ChevronLeft className="text-adam-neutral-100 h-3 w-3 p-0" />
      </Button>
      <span className="text-adam-neutral-300 text-xs">
        {branchIndex + 1}/{branchCount}
      </span>
      <Button
        variant="ghost"
        size="icon"
        disabled={branchIndex === branchCount - 1 || isLoading}
        className="hover:bg-adam-neutral-800 h-6 w-6 rounded-sm p-0"
        onClick={onNext}
      >
        <ChevronRight className="text-adam-neutral-100 h-3 w-3 p-0" />
      </Button>
    </>
  );
}

function ToolBlock({
  icon,
  title,
  loading,
  expanded,
  onPrimary,
  onToggle,
  previewBody,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  loading: boolean;
  expanded: boolean;
  /** Whole-bar click — typically opens the artifact/mesh in the viewer pane. */
  onPrimary?: () => void;
  /** Toggles the expandable `children` body. The toggle affordance is the
   *  hover-revealed chevron on the right; clicking it does NOT bubble to the
   *  primary action. */
  onToggle: () => void;
  /** Always-visible body slot (e.g. a thumbnail preview). Independent of
   *  `expanded` — shown whenever it's provided. */
  previewBody?: React.ReactNode;
  /** Expandable body slot — only rendered when `expanded` is true. The
   *  chevron is hidden entirely when this is omitted. */
  children?: React.ReactNode;
}) {
  return (
    <div className="group border-adam-neutral-700 bg-adam-neutral-900 text-adam-text-primary max-w-full min-w-0 overflow-hidden rounded-lg border text-sm">
      {previewBody ? (
        <div className="max-w-full min-w-0 overflow-hidden">{previewBody}</div>
      ) : null}
      <div
        className={cn(
          'hover:bg-adam-neutral-800 flex w-full items-stretch',
          previewBody && 'border-adam-neutral-700 border-t',
        )}
      >
        <button
          type="button"
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left',
            !onPrimary && 'cursor-default',
          )}
          onClick={onPrimary}
          disabled={!onPrimary}
        >
          {loading ? (
            <ActivityIndicator label={title} size="sm" className="shrink-0" />
          ) : (
            <span className="shrink-0">{icon}</span>
          )}
          <span className="min-w-0 flex-1 truncate">{title}</span>
        </button>
        {children ? (
          <button
            type="button"
            onClick={onToggle}
            aria-label={expanded ? 'Hide code' : 'Show code'}
            className={cn(
              'flex w-9 shrink-0 items-center justify-center transition-opacity focus-visible:opacity-100',
              expanded ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
            )}
          >
            {expanded ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>
        ) : null}
      </div>
      {expanded && children ? (
        <div className="border-adam-neutral-700 max-w-full min-w-0 overflow-hidden border-t">
          {children}
        </div>
      ) : null}
    </div>
  );
}

// Full AI SDK v6 tool-state union. The `approval-*` and `output-denied`
// states only fire when a tool opts into approval gating via
// `needsApproval` — our tools don't, so those branches are
// type-system-only. Still listed here so the prop type stays a
// superset of `ToolUIPart['state']` and we don't lose type safety the
// next time the SDK widens the union.
type ToolPartState =
  | 'input-streaming'
  | 'input-available'
  | 'approval-requested'
  | 'approval-responded'
  | 'output-available'
  | 'output-error'
  | 'output-denied';

function MeshToolBlock({
  state,
  meshId,
  expanded,
  onToggle,
  onViewMesh,
}: {
  state: ToolPartState;
  meshId: string | undefined;
  expanded: boolean;
  onToggle: () => void;
  onViewMesh?: (meshId: string) => void;
}) {
  const {
    data: { data: meshData },
    blob: { data: meshBlob },
  } = useMeshData({ id: meshId ?? '' });

  const meshStatus = meshData?.status;
  const isAwaitingMesh =
    state === 'output-available' &&
    !!meshId &&
    meshStatus !== 'success' &&
    meshStatus !== 'failure';
  const showPreview =
    state === 'output-available' &&
    !!meshId &&
    ((meshStatus === 'success' && !!meshBlob) || meshStatus === 'failure');

  const isError = state === 'output-error' || state === 'output-denied';
  const isPending =
    state === 'input-streaming' ||
    state === 'input-available' ||
    state === 'approval-requested' ||
    state === 'approval-responded';

  const title =
    isError || meshStatus === 'failure'
      ? 'Mesh generation failed'
      : meshStatus === 'success'
        ? '3D Object'
        : 'Generating mesh...';

  return (
    <ToolBlock
      icon={<Box className="h-4 w-4" />}
      title={title}
      loading={isPending || isAwaitingMesh}
      expanded={expanded}
      onToggle={onToggle}
      onPrimary={meshId ? () => onViewMesh?.(meshId) : undefined}
      previewBody={
        showPreview && meshId ? (
          <button
            type="button"
            className="block w-full p-2"
            onClick={() => onViewMesh?.(meshId)}
          >
            <MeshImagePreview meshId={meshId} />
          </button>
        ) : null
      }
    />
  );
}

function InspectionEvidencePanel({
  toolCallId,
  imageAttached,
  outputMessage,
}: {
  toolCallId: string;
  imageAttached: boolean;
  outputMessage?: string;
}) {
  const { conversation } = useConversation();
  const { user } = useAuth();
  const [expanded, setExpanded] = useState(false);
  const { data, isPending, isError } = useInspectionPreview({
    toolCallId,
    conversationId: conversation.id,
    ownerId: conversation.user_id,
    enabled: expanded && imageAttached,
  });
  // Only display a privately uploaded inspection sheet to its authenticated owner.
  if (!user || user.id !== conversation.user_id) return null;
  const extents =
    outputMessage?.match(
      /Actual exported STL bounds X x Y x Z = [0-9. x]+ mm; triangles = [0-9]+\./,
    )?.[0] ?? null;
  const statuses = [
    'GEOMETRY_MISMATCH',
    'OVERALL_SIZE_MATCH',
    'GEOMETRY_NOT_VERIFIED',
    'HOLE_CENTERLINE_OBSTRUCTED',
    'HOLE_CENTERLINE_CLEAR',
    'HOLE_CENTERLINE_NOT_VERIFIED',
  ].filter((status) => outputMessage?.includes(status));

  return (
    <div className="border-adam-neutral-700 border-t p-3">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
        className="text-adam-text-primary hover:text-adam-blue focus-visible:outline-adam-blue flex w-full items-center justify-between gap-2 rounded-md text-left text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <span>
          {imageAttached
            ? 'Visa CAD-granskning – 7 vyer'
            : 'CAD-granskning – bild saknas'}
        </span>
        {expanded ? (
          <ChevronUp className="h-4 w-4" />
        ) : (
          <ChevronDown className="h-4 w-4" />
        )}
      </button>
      {expanded && (
        <div className="text-adam-text-secondary mt-3 space-y-2 text-xs">
          {!imageAttached ? (
            <p role="status">
              Sjubildersbilden kunde inte sparas. Tillgängliga geometriska
              mätningar visas nedan, men den visuella granskningen är inte
              verifierad.
            </p>
          ) : data ? (
            <img
              src={data}
              alt="OpenSCAD-granskningsbild med isometrisk vy, fram-, bak-, vänster-, höger-, topp- och bottenvy"
              className="border-adam-neutral-700 h-auto w-full rounded-md border object-contain"
            />
          ) : isPending ? (
            <ActivityIndicator label="Läser granskningsbild" size="sm" />
          ) : isError ? (
            <p role="status">Granskningsbilden kunde inte hämtas.</p>
          ) : null}
          {extents && <p className="wrap-break-word">{extents}</p>}
          {statuses.length > 0 && (
            <p>Geometrisk kontroll: {statuses.join(', ')}</p>
          )}
          <p>
            Bilden är ett granskningsunderlag. Mått- och hålkontroller
            verifierar endast de egenskaper som uttryckligen mäts. AI:ns
            slutliga svar ska redovisa varför modellen bedöms klar och vad som
            återstår att verifiera.
          </p>
        </div>
      )}
    </div>
  );
}

function ParametricImagePreview({
  toolCallId,
  project,
}: {
  toolCallId: string;
  project: ParametricArtifact['project'];
}) {
  // Same get-or-generate path VisualCard uses: download cached PNG at
  // `images/{userId}/{convId}/preview-{toolCallId}`, otherwise compile
  // the SCAD via the singleton tool worker and render either the colored
  // OFF (preferred) or the plain STL. The tool execution uploads this
  // preview before `addToolOutput`, so on a healthy flow the download
  // branch wins.
  //
  // Worker is the module-singleton so it doesn't die when MessageBubble
  // remounts on conversation switch — otherwise the regenerate path
  // rejects with "Worker terminated" mid-flight and the bubble stays
  // empty forever.
  const { conversation } = useConversation();
  const { data: thumbnailUrl, isPending } = usePreview({
    id: toolCallId,
    conversationId: conversation.id,
    userId: conversation.user_id,
    generateBlob: async () => {
      const { stl, off } = await previewScadColoredViaToolWorker(project);
      if (off) {
        const colored = await generateColoredPreview(off);
        if (colored) return pngDataUrlToBlob(colored);
      }
      return pngDataUrlToBlob(await generatePreview(stl, 'stl'));
    },
  });
  if (thumbnailUrl) {
    return (
      <div className="bg-adam-neutral-950 relative aspect-square w-full">
        <img
          src={thumbnailUrl}
          alt=""
          className="h-full w-full object-cover"
          draggable={false}
        />
      </div>
    );
  }
  if (isPending) {
    return (
      <div className="bg-adam-neutral-950 relative flex aspect-square w-full items-center justify-center">
        <ActivityIndicator
          label="Rendering preview"
          dotClassName="bg-adam-neutral-500"
        />
      </div>
    );
  }
  return null;
}

function MeshContextChip({
  meshId,
  filename,
  fileType,
}: {
  meshId: string;
  filename?: string;
  fileType: string;
}) {
  const label = filename ?? `mesh ${meshId.slice(0, 6)}`;
  return (
    <div className="border-adam-neutral-700 bg-adam-neutral-900 flex items-center gap-2 overflow-hidden rounded-lg border p-1.5">
      <div className="h-12 w-12 shrink-0 overflow-hidden rounded-md">
        <MeshImagePreview meshId={meshId} />
      </div>
      <div className="flex min-w-0 flex-col">
        <span className="text-adam-text-primary truncate text-xs font-medium">
          {label}
        </span>
        <span className="text-adam-text-secondary text-xs">
          {fileType.toUpperCase()}
        </span>
      </div>
    </div>
  );
}
