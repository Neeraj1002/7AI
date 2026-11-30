export { requestMagicLink, verifyMagicLink } from './magic-link';
export { resolveRequestIdentity, type RequestIdentity } from './request-identity';
export {
  isAuthConfigured,
  signThumbnailLinkToken,
  verifyThumbnailLinkToken,
  signExportLinkToken,
  verifyExportLinkToken,
  type ExportLinkFormat,
} from './jwt';
export type { Session } from './types';
