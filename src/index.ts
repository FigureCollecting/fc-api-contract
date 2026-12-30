// coordinator.v1 — the client-facing wire contract.
//
// Wire types are generated from proto/ by protoc-gen-es and re-exported here.
// The hand-written helpers (version, hlc, sync-vocabulary, origin-trace, report)
// exist because the merge token's grammar, the facet-key grammar, the form of
// origin_trace and the rules of an error report are part of the contract: the
// coordinator and every client must order and validate them identically, and
// the golden vectors are the shared tests. UI helpers stay in fc-shared.

export {
  CompareRequestSchema,
  CompareResponseSchema,
  CoverageSchema,
  CompareService,
  file_coordinator_v1_compare,
} from './gen/coordinator/v1/compare_pb.js';
export type {
  CompareRequest,
  CompareResponse,
  Coverage,
} from './gen/coordinator/v1/compare_pb.js';

export {
  SyncEventSchema,
  DeltaRequestSchema,
  DeltaResponseSchema,
  PushRequestSchema,
  PushResultSchema,
  PushResponseSchema,
  StatusRequestSchema,
  StatusResponseSchema,
  SyncOp,
  SyncOpSchema,
  PushOutcome,
  PushOutcomeSchema,
  SyncService,
  file_coordinator_v1_sync,
} from './gen/coordinator/v1/sync_pb.js';
export type {
  SyncEvent,
  DeltaRequest,
  DeltaResponse,
  PushRequest,
  PushResult,
  PushResponse,
  StatusRequest,
  StatusResponse,
} from './gen/coordinator/v1/sync_pb.js';

export {
  ProductRefSchema,
  SourceItemSchema,
  CardTextSchema,
  ProductCardSchema,
  ProductKind,
  ProductKindSchema,
  PriceHeadlineSchema,
  GetProductsRequestSchema,
  GetProductsResponseSchema,
  GetProductImagesRequestSchema,
  GetProductImagesResponseSchema,
  ProductImagesSchema,
  ProductImageSchema,
  ImageMaskSchema,
  ImageTierSchema,
  KnownImageListSchema,
  ContactBandSchema,
  SearchProductsRequestSchema,
  SearchProductsResponseSchema,
  CatalogService,
  file_coordinator_v1_catalog,
} from './gen/coordinator/v1/catalog_pb.js';
export type {
  ProductRef,
  SourceItem,
  CardText,
  ProductCard,
  PriceHeadline,
  GetProductsRequest,
  GetProductsResponse,
  GetProductImagesRequest,
  GetProductImagesResponse,
  ProductImages,
  ProductImage,
  ImageMask,
  ImageTier,
  KnownImageList,
  ContactBand,
  SearchProductsRequest,
  SearchProductsResponse,
} from './gen/coordinator/v1/catalog_pb.js';

export {
  ImportMfcExportRequestSchema,
  ImportMfcExportResponseSchema,
  ImportReviewGroupSchema,
  ImportReviewItemSchema,
  ImportReviewKind,
  ImportReviewKindSchema,
  ImportAnswer,
  ImportAnswerSchema,
  UnresolvedMfcRowSchema,
  ImportService,
  file_coordinator_v1_import,
} from './gen/coordinator/v1/import_pb.js';
export type {
  ImportMfcExportRequest,
  ImportMfcExportResponse,
  ImportReviewGroup,
  ImportReviewItem,
  UnresolvedMfcRow,
} from './gen/coordinator/v1/import_pb.js';

export {
  GetCapabilitiesRequestSchema,
  GetCapabilitiesResponseSchema,
  HeightOrigin,
  HeightOriginSchema,
  HeightRecordSchema,
  GetHeightRequestSchema,
  GetHeightResponseSchema,
  SetHeightRequestSchema,
  SetHeightResponseSchema,
  UndoHeightRequestSchema,
  UndoHeightResponseSchema,
  CurationService,
  file_coordinator_v1_curation,
} from './gen/coordinator/v1/curation_pb.js';
export type {
  GetCapabilitiesRequest,
  GetCapabilitiesResponse,
  HeightRecord,
  GetHeightRequest,
  GetHeightResponse,
  SetHeightRequest,
  SetHeightResponse,
  UndoHeightRequest,
  UndoHeightResponse,
} from './gen/coordinator/v1/curation_pb.js';

export {
  MAX_FUTURE_SKEW_MS,
  MAX_HLC_COUNTER,
  SERVER_DEVICE_ID,
  VersionError,
  canonicalInstant,
  canonicalVersion,
  compareVersion,
  isCanonicalVersion,
  normaliseDeviceId,
  parseVersion,
} from './version.js';
export type { ParsedVersion } from './version.js';

export { Hlc } from './hlc.js';
export type { HlcClock, HlcOptions, HlcState } from './hlc.js';

export {
  ACCOUNT_PREFS,
  COLLECTION_KINDS,
  DEFAULT_COLLECTION_ID,
  DISPOSAL_REASONS,
  FACET_KEY_GRAMMARS,
  IMPORT_ITEMS,
  MAX_PAYLOAD_BYTES,
  OCCURRENCE_STATUSES,
  OCC_FIELDS,
  PUSH_REJECT_REASONS,
  SERVER_FACET_FAMILIES,
  SERVER_FACET_PAYLOAD_SCHEMAS,
  UF_FIELDS,
  USER_FACET_FAMILIES,
  USER_FACET_PAYLOAD_SCHEMAS,
  accountPrefKey,
  buildFacetKey,
  canonicalMfcId,
  collNameKey,
  collectionRef,
  answerKey,
  importItemKey,
  importMarkerKey,
  importOccIdFromMac,
  importPrefKey,
  mfcImportOccName,
  occFacetKey,
  occOriginKey,
  occTagKey,
  parseCollectionRef,
  parseServerFacetKey,
  parseUserFacetKey,
  payloadSchemaPath,
  photoPickKey,
  tagNameKey,
  ufFacetKey,
  ufKindTagKey,
  ufTagKey,
} from './sync-vocabulary.js';
export type {
  AccountPref,
  CollectionKind,
  CollectionRef,
  DisposalReason,
  FacetFamily,
  FacetKey,
  FacetKeyGrammar,
  ImportItem,
  OccField,
  OccurrenceStatus,
  PushRejectReason,
  ServerFacetFamily,
  ServerFacetKey,
  UfField,
  UserFacetFamily,
  UserFacetKey,
} from './sync-vocabulary.js';

export { isTraceId } from './origin-trace.js';

export {
  ClientReportSchema,
  ReportFrameSchema,
  SubmitRequestSchema,
  SubmitResponseSchema,
  ReportKind,
  ReportKindSchema,
  ReportErrorClass,
  ReportErrorClassSchema,
  ReportConnectCode,
  ReportConnectCodeSchema,
  ReportRoute,
  ReportRouteSchema,
  ReportDevice,
  ReportDeviceSchema,
  ReportService,
  file_coordinator_v1_report,
} from './gen/coordinator/v1/report_pb.js';
export type { ClientReport, ReportFrame, SubmitRequest, SubmitResponse } from './gen/coordinator/v1/report_pb.js';

export {
  MAX_REPORT_FRAMES,
  MAX_REPORT_REPEATS,
  MAX_REPORT_TRACES,
  REPORT_LOG_KEYS,
  REPORT_MINUTE_FUTURE,
  REPORT_MINUTE_PAST,
  REPORT_RULES,
  isReportId,
  mintReportId,
  reportLogFields,
  validateClientReport,
  validateSubmitRequest,
} from './report.js';
export type { ReportLogFields, ReportRule } from './report.js';
