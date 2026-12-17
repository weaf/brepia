/** UI metadata stored atomically with the owning assistant message's project. */
export type OpenScadParameterSet = Record<string, string>;
export type OpenScadParameterSets = Record<string, OpenScadParameterSet>;
export type SavedVariants = {
  originalParameters: OpenScadParameterSet;
  parameterSets: OpenScadParameterSets;
  activeName: string | null;
};
