import { ktlCantileverStressSource as source } from './ktlCantileverStressSourceV1.ts';

export const ktlCantileverStressV1 = {
  id: 'builtin:ktl-cantilever-stress',
  version: 1,
  name: 'KTL Cantilever (Stress Model)',
  category: 'Railway',
  description:
    'Swedish single-cantilever contact-line review model with mast-side insulators, drag rod, diagonal tube, lower tube and downward-sloping addition tube. Detailed dimensions remain approximate and are not a Trafikverket-compliant design.',
  supportedUse:
    'Use for Brepia geometry, parameter, export and UI review only. Do not use this model as a compliant railway design or installation basis.',
  source: {
    kind: 'brep',
    source,
  },
  presentation: {
    parameterOrder: [
      'mastHeight',
      'attachmentHeight',
      'cantileverReach',
      'wireLateralOffset',
      'contactWireHeight',
      'systemHeight',
      'supportBraceAngleDeg',
    ],
    parameters: {
      mastHeight: {
        label: 'Mast height',
        visibility: 'visible',
        tier: 'basic',
      },
      attachmentHeight: {
        label: 'Attachment height',
        visibility: 'visible',
        tier: 'basic',
      },
      cantileverReach: {
        label: 'Cantilever reach',
        visibility: 'visible',
        tier: 'basic',
      },
      wireLateralOffset: {
        label: 'Wire lateral offset',
        visibility: 'visible',
        tier: 'advanced',
      },
      contactWireHeight: {
        label: 'Contact-wire height',
        visibility: 'visible',
        tier: 'basic',
      },
      systemHeight: {
        label: 'Messenger/contact separation',
        visibility: 'visible',
        tier: 'advanced',
      },
      supportBraceAngleDeg: {
        label: 'Support brace angle',
        visibility: 'visible',
        tier: 'advanced',
      },
    },
    groups: [
      {
        id: 'support',
        label: 'Mast and cantilever',
        parameterIds: ['mastHeight', 'attachmentHeight', 'cantileverReach', 'supportBraceAngleDeg'],
      },
      {
        id: 'contact-system',
        label: 'Contact system',
        parameterIds: ['contactWireHeight', 'systemHeight', 'wireLateralOffset'],
      },
    ],
  },
} as const;
