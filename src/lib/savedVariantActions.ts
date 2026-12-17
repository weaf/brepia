import type { OpenScadProject } from '@shared/openScadProject';
import {
  applyParameterSet,
  captureCustomizerValues,
  mergeImportedVariants,
  validateVariantName,
  serializeOpenScadPresetJson,
  type SavedVariants,
  type OpenScadParameterSets,
} from './openScadPresets';

// Adapted from Viewer's savedVariantActions at the pinned upstream commit.
// Pure transitions let Brepia own authentication, serialization and persistence.
export type SavedVariantAction =
  | { type: 'create' | 'select' | 'rename'; name: string }
  | { type: 'update' | 'delete' | 'reset' }
  | { type: 'import'; sets: OpenScadParameterSets };

export function changeSavedVariant(
  project: OpenScadProject,
  saved: SavedVariants,
  action: SavedVariantAction,
): { project: OpenScadProject; saved: SavedVariants; skipped: string[] } {
  let next = { ...saved };
  let nextProject = project;
  let skipped: string[] = [];
  const source = project.files.find(
    (file) => file.path === project.entrypointPath,
  )!.content;
  const selected = () => {
    if (
      !saved.activeName ||
      !Object.hasOwn(saved.parameterSets, saved.activeName)
    ) {
      throw new Error('Choose a saved variant first.');
    }
    return saved.activeName;
  };
  const availableName = (raw: string, except?: string) => {
    const name = validateVariantName(raw);
    if (name !== except && Object.hasOwn(saved.parameterSets, name)) {
      throw new Error('A variant with that name already exists.');
    }
    return name;
  };
  switch (action.type) {
    case 'create': {
      const name = availableName(action.name);
      const values = captureCustomizerValues(source);
      if (!Object.keys(values).length)
        throw new Error('No Customizer parameters found.');
      next = {
        ...saved,
        parameterSets: { ...saved.parameterSets, [name]: values },
        activeName: name,
      };
      break;
    }
    case 'select':
    case 'reset': {
      if (
        action.type === 'select' &&
        !Object.hasOwn(saved.parameterSets, action.name)
      ) {
        throw new Error('Variant does not exist.');
      }
      const result = applyParameterSet(project, {
        ...saved.originalParameters,
        ...(action.type === 'select' ? saved.parameterSets[action.name] : {}),
      });
      nextProject = result.project;
      skipped = result.skipped;
      next.activeName = action.type === 'select' ? action.name : null;
      break;
    }
    case 'update': {
      const name = selected();
      next.parameterSets = {
        ...saved.parameterSets,
        [name]: captureCustomizerValues(source),
      };
      break;
    }
    case 'rename': {
      const old = selected(),
        name = availableName(action.name, old);
      next.parameterSets = Object.fromEntries(
        Object.entries(saved.parameterSets).map(([key, value]) => [
          key === old ? name : key,
          value,
        ]),
      );
      next.activeName = name;
      break;
    }
    case 'delete': {
      const name = selected();
      next.parameterSets = Object.fromEntries(
        Object.entries(saved.parameterSets).filter(([key]) => key !== name),
      );
      next.activeName = null;
      break;
    }
    case 'import':
      if (!Object.keys(action.sets).length)
        throw new Error('No variants in this JSON file.');
      next.parameterSets = mergeImportedVariants(
        saved.parameterSets,
        action.sets,
      );
  }
  // Enforce the same limits on locally created, merged and imported presets.
  serializeOpenScadPresetJson(next.parameterSets);
  return { project: nextProject, saved: next, skipped };
}
