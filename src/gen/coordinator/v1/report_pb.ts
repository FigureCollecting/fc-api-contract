// ============================================================================
// coordinator.v1 — error reports from the app.
//
// When the app hits a failure it does not expect, it may send one report of
// it, with the user's consent, so the failure can be found in the server's
// logs and joined to the requests around it. A report says WHAT failed and
// WHERE in the app's own code, never what the user was doing it to.
//
// NO FREE TEXT. Every field is an enum, a bounded number, a bool or a string
// of a fixed shape. A report never carries an error message, a URL, a query,
// a function name or anything the user typed: those are where a figure name,
// a search term, a barcode or an email address would ride. The four strings
// are checked against their shapes, and validateClientReport() in this
// package is the one check of a report (validateSubmitRequest() of the whole
// request): the client runs it before it sends and the server runs it on
// what it receives, so both agree on what is valid. It returns null or one
// fixed rule id (REPORT_RULES): report.unknown_field when the request, the
// report or a frame carries a field this file does not have, else the first
// broken rule in field-number order.
//
// SHAPE LIMITS. A shape check cannot tell a value that merely fits a shape
// from a real one, so all four string fields rely on the client:
//   report_id  letters or digits taken from data fit (R5B0C7C7E). The
//              client sets it only from mintReportId().
//   build_id   hex taken from an id fits (sha-9f86d08). The client sets it
//              only from its build constant.
//   asset      a name shaped like an email or a figure name with its other
//              characters made underscores, a barcode, or a uuid or EAN-8
//              in the hash slot all fit. The client checks each frame
//              against the list of chunks its own build emitted and leaves
//              out any other.
//   traces     hex taken from a uuid, an account id or a padded barcode
//              fits a trace id. The client sends only trace ids it minted
//              itself for the signed-in account.
//
// THE FIELDS AND THEIR BOUNDS (the validator enforces each one):
//   report_id     ^R[0-9A-HJKMNP-TV-Z]{8}$ (R and 8 Crockford base32
//                 characters) with at least one letter after the R, so the
//                 body is never an 8-digit run that reads as an EAN-8.
//                 mintReportId() draws it from a CSPRNG; isReportId() checks.
//   kind          set, a known value.
//   error_class   set, a known value: the class the failure was thrown as.
//   connect_code  set, a known value: NONE when the failure is not an RPC
//                 error; values 1 to 16 are the Connect codes by number.
//   http_status   0 or 100 to 599 (0: no HTTP response).
//   route         set, a known value: the app screen the failure happened on.
//   frames        at most 10 frames, the innermost first, each one of the
//                 app's own bundled files: asset matches
//                 ^assets/[A-Za-z0-9_]{1,30}-[A-Za-z0-9_-]{8}\.js$ (the name
//                 the bundler emits), line and col 1 to 9,999,999. A frame of
//                 any other file is left out, never sent with its URL.
//   traces        at most 8 traces, each a W3C trace id (isTraceId()): the
//                 ids of the requests that led up to the failure.
//   build_id      ^(sha-[0-9a-f]{7}(-next)?|dev)$, the app build.
//   online        whether the device said it was online.
//   device        set, a known value.
//   minute        epoch minutes when the failure happened, from 15 days
//                 before to 1 day after the server's clock (21,600 and
//                 1,440 minutes).
//   repeats       at most 999: how many more times the same failure happened
//                 before the report was sent.
//
// ON THE SERVER. Submit is a signed-in call like any other. The server:
//   1. decodes ReportService with ignoreUnknownFields: false (Connect's
//      default is true, which drops an unknown JSON key unseen) and runs
//      validateSubmitRequest() on every request. It answers a request that
//      fails INVALID_ARGUMENT with a fixed message, the same for every rule,
//      and writes one line with the rule id; it never echoes, logs or traces
//      the bytes of a rejected report. An unknown field, in JSON or binary,
//      is rejected too.
//   2. answers RESOURCE_EXHAUSTED past its limits (per device, per account
//      and overall), and writes one line naming only which limit.
//   3. writes one line per accepted report from the allow-listed log keys
//      (README: Error reports), built by reportLogFields(), never by printing
//      the message. reportLogFields() is called only on the report of a
//      request validateSubmitRequest() accepted, since it checks nothing
//      itself. A repeat of a report_id from the same signed-in device is
//      answered OK and logged once. A report stays valid for 16 days (the
//      minute window). The server keeps each report_id it has seen for
//      at least 16 days while it runs; a restart or a second server
//      process may log one repeat.
// The response is empty.
//
// ON A CLIENT. A report is sent only with the user's consent. A failed
// Submit is never itself reported, so a report cannot cause another. After
// RESOURCE_EXHAUSTED or INVALID_ARGUMENT the client does not resend the same
// report.
// ============================================================================

// @generated by protoc-gen-es v2.15.0 with parameter "target=ts,import_extension=js"
// @generated from file coordinator/v1/report.proto (package coordinator.v1, syntax proto3)
/* eslint-disable */

import type { GenEnum, GenFile, GenMessage, GenService } from "@bufbuild/protobuf/codegenv2";
import { enumDesc, fileDesc, messageDesc, serviceDesc } from "@bufbuild/protobuf/codegenv2";
import type { Message } from "@bufbuild/protobuf";

/**
 * Describes the file coordinator/v1/report.proto.
 */
export const file_coordinator_v1_report: GenFile = /*@__PURE__*/
  fileDesc("Chtjb29yZGluYXRvci92MS9yZXBvcnQucHJvdG8SDmNvb3JkaW5hdG9yLnYxIjcKC1JlcG9ydEZyYW1lEg0KBWFzc2V0GAEgASgJEgwKBGxpbmUYAiABKA0SCwoDY29sGAMgASgNIqoDCgxDbGllbnRSZXBvcnQSEQoJcmVwb3J0X2lkGAEgASgJEigKBGtpbmQYAiABKA4yGi5jb29yZGluYXRvci52MS5SZXBvcnRLaW5kEjUKC2Vycm9yX2NsYXNzGAMgASgOMiAuY29vcmRpbmF0b3IudjEuUmVwb3J0RXJyb3JDbGFzcxI3Cgxjb25uZWN0X2NvZGUYBCABKA4yIS5jb29yZGluYXRvci52MS5SZXBvcnRDb25uZWN0Q29kZRITCgtodHRwX3N0YXR1cxgFIAEoDRIqCgVyb3V0ZRgGIAEoDjIbLmNvb3JkaW5hdG9yLnYxLlJlcG9ydFJvdXRlEisKBmZyYW1lcxgHIAMoCzIbLmNvb3JkaW5hdG9yLnYxLlJlcG9ydEZyYW1lEg4KBnRyYWNlcxgIIAMoCRIQCghidWlsZF9pZBgJIAEoCRIOCgZvbmxpbmUYCiABKAgSLAoGZGV2aWNlGAsgASgOMhwuY29vcmRpbmF0b3IudjEuUmVwb3J0RGV2aWNlEg4KBm1pbnV0ZRgMIAEoDRIPCgdyZXBlYXRzGA0gASgNIj0KDVN1Ym1pdFJlcXVlc3QSLAoGcmVwb3J0GAEgASgLMhwuY29vcmRpbmF0b3IudjEuQ2xpZW50UmVwb3J0IhAKDlN1Ym1pdFJlc3BvbnNlKrQBCgpSZXBvcnRLaW5kEhsKF1JFUE9SVF9LSU5EX1VOU1BFQ0lGSUVEEAASHAoYUkVQT1JUX0tJTkRfV0lORE9XX0VSUk9SEAESIwofUkVQT1JUX0tJTkRfVU5IQU5ETEVEX1JFSkVDVElPThACEhYKElJFUE9SVF9LSU5EX1JFTkRFUhADEhkKFVJFUE9SVF9LSU5EX1NZTkNfUEFTUxAEEhMKD1JFUE9SVF9LSU5EX1JQQxAFKrIFChBSZXBvcnRFcnJvckNsYXNzEiIKHlJFUE9SVF9FUlJPUl9DTEFTU19VTlNQRUNJRklFRBAAEhwKGFJFUE9SVF9FUlJPUl9DTEFTU19FUlJPUhABEiEKHVJFUE9SVF9FUlJPUl9DTEFTU19UWVBFX0VSUk9SEAISIgoeUkVQT1JUX0VSUk9SX0NMQVNTX1JBTkdFX0VSUk9SEAMSJgoiUkVQT1JUX0VSUk9SX0NMQVNTX1JFRkVSRU5DRV9FUlJPUhAEEiMKH1JFUE9SVF9FUlJPUl9DTEFTU19TWU5UQVhfRVJST1IQBRIhCh1SRVBPUlRfRVJST1JfQ0xBU1NfRVZBTF9FUlJPUhAGEiAKHFJFUE9SVF9FUlJPUl9DTEFTU19VUklfRVJST1IQBxImCiJSRVBPUlRfRVJST1JfQ0xBU1NfQUdHUkVHQVRFX0VSUk9SEAgSKgomUkVQT1JUX0VSUk9SX0NMQVNTX0FVVEhfUkVRVUlSRURfRVJST1IQCRIsCihSRVBPUlRfRVJST1JfQ0xBU1NfUkVMT0FEX1JFUVVJUkVEX0VSUk9SEAoSJAogUkVQT1JUX0VSUk9SX0NMQVNTX05FVFdPUktfRVJST1IQCxIiCh5SRVBPUlRfRVJST1JfQ0xBU1NfTE9HSU5fRVJST1IQDBImCiJSRVBPUlRfRVJST1JfQ0xBU1NfRU5ST0xNRU5UX0VSUk9SEA0SJQohUkVQT1JUX0VSUk9SX0NMQVNTX1BST1RPQ09MX0VSUk9SEA4SJAogUkVQT1JUX0VSUk9SX0NMQVNTX0NPTk5FQ1RfRVJST1IQDxIkCiBSRVBPUlRfRVJST1JfQ0xBU1NfRE9NX0VYQ0VQVElPThAQEhwKGFJFUE9SVF9FUlJPUl9DTEFTU19PVEhFUhARKr4FChFSZXBvcnRDb25uZWN0Q29kZRIjCh9SRVBPUlRfQ09OTkVDVF9DT0RFX1VOU1BFQ0lGSUVEEAASIAocUkVQT1JUX0NPTk5FQ1RfQ09ERV9DQU5DRUxFRBABEh8KG1JFUE9SVF9DT05ORUNUX0NPREVfVU5LTk9XThACEigKJFJFUE9SVF9DT05ORUNUX0NPREVfSU5WQUxJRF9BUkdVTUVOVBADEikKJVJFUE9SVF9DT05ORUNUX0NPREVfREVBRExJTkVfRVhDRUVERUQQBBIhCh1SRVBPUlRfQ09OTkVDVF9DT0RFX05PVF9GT1VORBAFEiYKIlJFUE9SVF9DT05ORUNUX0NPREVfQUxSRUFEWV9FWElTVFMQBhIpCiVSRVBPUlRfQ09OTkVDVF9DT0RFX1BFUk1JU1NJT05fREVOSUVEEAcSKgomUkVQT1JUX0NPTk5FQ1RfQ09ERV9SRVNPVVJDRV9FWEhBVVNURUQQCBIrCidSRVBPUlRfQ09OTkVDVF9DT0RFX0ZBSUxFRF9QUkVDT05ESVRJT04QCRIfChtSRVBPUlRfQ09OTkVDVF9DT0RFX0FCT1JURUQQChIkCiBSRVBPUlRfQ09OTkVDVF9DT0RFX09VVF9PRl9SQU5HRRALEiUKIVJFUE9SVF9DT05ORUNUX0NPREVfVU5JTVBMRU1FTlRFRBAMEiAKHFJFUE9SVF9DT05ORUNUX0NPREVfSU5URVJOQUwQDRIjCh9SRVBPUlRfQ09OTkVDVF9DT0RFX1VOQVZBSUxBQkxFEA4SIQodUkVQT1JUX0NPTk5FQ1RfQ09ERV9EQVRBX0xPU1MQDxInCiNSRVBPUlRfQ09OTkVDVF9DT0RFX1VOQVVUSEVOVElDQVRFRBAQEhwKGFJFUE9SVF9DT05ORUNUX0NPREVfTk9ORRARKsgCCgtSZXBvcnRSb3V0ZRIcChhSRVBPUlRfUk9VVEVfVU5TUEVDSUZJRUQQABIbChdSRVBPUlRfUk9VVEVfQ09MTEVDVElPThABEhkKFVJFUE9SVF9ST1VURV9ESVNDT1ZFUhACEhYKElJFUE9SVF9ST1VURV9TVEFUUxADEhgKFFJFUE9SVF9ST1VURV9QUk9GSUxFEAQSGQoVUkVQT1JUX1JPVVRFX1NFVFRJTkdTEAUSFwoTUkVQT1JUX1JPVVRFX0lNUE9SVBAGEhcKE1JFUE9SVF9ST1VURV9SRVZJRVcQBxIYChRSRVBPUlRfUk9VVEVfUFJJVkFDWRAIEhkKFVJFUE9SVF9ST1VURV9DQUxMQkFDSxAJEhcKE1JFUE9SVF9ST1VURV9GSUdVUkUQChIWChJSRVBPUlRfUk9VVEVfT1RIRVIQCyqhAQoMUmVwb3J0RGV2aWNlEh0KGVJFUE9SVF9ERVZJQ0VfVU5TUEVDSUZJRUQQABIcChhSRVBPUlRfREVWSUNFX0lPU19TQUZBUkkQARIgChxSRVBPUlRfREVWSUNFX0FORFJPSURfQ0hST01FEAISGQoVUkVQT1JUX0RFVklDRV9ERVNLVE9QEAMSFwoTUkVQT1JUX0RFVklDRV9PVEhFUhAEMlgKDVJlcG9ydFNlcnZpY2USRwoGU3VibWl0Eh0uY29vcmRpbmF0b3IudjEuU3VibWl0UmVxdWVzdBoeLmNvb3JkaW5hdG9yLnYxLlN1Ym1pdFJlc3BvbnNlYgZwcm90bzM");

/**
 * One stack frame in one of the app's own bundled files. No function name.
 *
 * @generated from message coordinator.v1.ReportFrame
 */
export type ReportFrame = Message<"coordinator.v1.ReportFrame"> & {
  /**
   * @generated from field: string asset = 1;
   */
  asset: string;

  /**
   * @generated from field: uint32 line = 2;
   */
  line: number;

  /**
   * @generated from field: uint32 col = 3;
   */
  col: number;
};

/**
 * Describes the message coordinator.v1.ReportFrame.
 * Use `create(ReportFrameSchema)` to create a new message.
 */
export const ReportFrameSchema: GenMessage<ReportFrame> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_report, 0);

/**
 * One report. Every field name is also a log key, prefixed "report_"
 * (README: Error reports); adding a field adds a key.
 *
 * @generated from message coordinator.v1.ClientReport
 */
export type ClientReport = Message<"coordinator.v1.ClientReport"> & {
  /**
   * @generated from field: string report_id = 1;
   */
  reportId: string;

  /**
   * @generated from field: coordinator.v1.ReportKind kind = 2;
   */
  kind: ReportKind;

  /**
   * @generated from field: coordinator.v1.ReportErrorClass error_class = 3;
   */
  errorClass: ReportErrorClass;

  /**
   * @generated from field: coordinator.v1.ReportConnectCode connect_code = 4;
   */
  connectCode: ReportConnectCode;

  /**
   * @generated from field: uint32 http_status = 5;
   */
  httpStatus: number;

  /**
   * @generated from field: coordinator.v1.ReportRoute route = 6;
   */
  route: ReportRoute;

  /**
   * @generated from field: repeated coordinator.v1.ReportFrame frames = 7;
   */
  frames: ReportFrame[];

  /**
   * @generated from field: repeated string traces = 8;
   */
  traces: string[];

  /**
   * @generated from field: string build_id = 9;
   */
  buildId: string;

  /**
   * @generated from field: bool online = 10;
   */
  online: boolean;

  /**
   * @generated from field: coordinator.v1.ReportDevice device = 11;
   */
  device: ReportDevice;

  /**
   * @generated from field: uint32 minute = 12;
   */
  minute: number;

  /**
   * @generated from field: uint32 repeats = 13;
   */
  repeats: number;
};

/**
 * Describes the message coordinator.v1.ClientReport.
 * Use `create(ClientReportSchema)` to create a new message.
 */
export const ClientReportSchema: GenMessage<ClientReport> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_report, 1);

/**
 * @generated from message coordinator.v1.SubmitRequest
 */
export type SubmitRequest = Message<"coordinator.v1.SubmitRequest"> & {
  /**
   * @generated from field: coordinator.v1.ClientReport report = 1;
   */
  report?: ClientReport | undefined;
};

/**
 * Describes the message coordinator.v1.SubmitRequest.
 * Use `create(SubmitRequestSchema)` to create a new message.
 */
export const SubmitRequestSchema: GenMessage<SubmitRequest> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_report, 2);

/**
 * @generated from message coordinator.v1.SubmitResponse
 */
export type SubmitResponse = Message<"coordinator.v1.SubmitResponse"> & {
};

/**
 * Describes the message coordinator.v1.SubmitResponse.
 * Use `create(SubmitResponseSchema)` to create a new message.
 */
export const SubmitResponseSchema: GenMessage<SubmitResponse> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_report, 3);

/**
 * What raised the failure in the app.
 *
 * @generated from enum coordinator.v1.ReportKind
 */
export enum ReportKind {
  /**
   * @generated from enum value: REPORT_KIND_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,

  /**
   * An uncaught error (window "error").
   *
   * @generated from enum value: REPORT_KIND_WINDOW_ERROR = 1;
   */
  WINDOW_ERROR = 1,

  /**
   * A rejected promise nothing handled (window "unhandledrejection").
   *
   * @generated from enum value: REPORT_KIND_UNHANDLED_REJECTION = 2;
   */
  UNHANDLED_REJECTION = 2,

  /**
   * An error a React error boundary caught while rendering.
   *
   * @generated from enum value: REPORT_KIND_RENDER = 3;
   */
  RENDER = 3,

  /**
   * A sync pass that ended in an error.
   *
   * @generated from enum value: REPORT_KIND_SYNC_PASS = 4;
   */
  SYNC_PASS = 4,

  /**
   * An RPC that failed.
   *
   * @generated from enum value: REPORT_KIND_RPC = 5;
   */
  RPC = 5,
}

/**
 * Describes the enum coordinator.v1.ReportKind.
 */
export const ReportKindSchema: GenEnum<ReportKind> = /*@__PURE__*/
  enumDesc(file_coordinator_v1_report, 0);

/**
 * The class the failure was thrown as.
 *
 * @generated from enum coordinator.v1.ReportErrorClass
 */
export enum ReportErrorClass {
  /**
   * @generated from enum value: REPORT_ERROR_CLASS_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_ERROR = 1;
   */
  ERROR = 1,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_TYPE_ERROR = 2;
   */
  TYPE_ERROR = 2,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_RANGE_ERROR = 3;
   */
  RANGE_ERROR = 3,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_REFERENCE_ERROR = 4;
   */
  REFERENCE_ERROR = 4,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_SYNTAX_ERROR = 5;
   */
  SYNTAX_ERROR = 5,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_EVAL_ERROR = 6;
   */
  EVAL_ERROR = 6,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_URI_ERROR = 7;
   */
  URI_ERROR = 7,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_AGGREGATE_ERROR = 8;
   */
  AGGREGATE_ERROR = 8,

  /**
   * The app's own sign-in and network errors.
   *
   * @generated from enum value: REPORT_ERROR_CLASS_AUTH_REQUIRED_ERROR = 9;
   */
  AUTH_REQUIRED_ERROR = 9,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_RELOAD_REQUIRED_ERROR = 10;
   */
  RELOAD_REQUIRED_ERROR = 10,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_NETWORK_ERROR = 11;
   */
  NETWORK_ERROR = 11,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_LOGIN_ERROR = 12;
   */
  LOGIN_ERROR = 12,

  /**
   * @generated from enum value: REPORT_ERROR_CLASS_ENROLMENT_ERROR = 13;
   */
  ENROLMENT_ERROR = 13,

  /**
   * The sync engine's protocol error (the server answered something it must not).
   *
   * @generated from enum value: REPORT_ERROR_CLASS_PROTOCOL_ERROR = 14;
   */
  PROTOCOL_ERROR = 14,

  /**
   * An RPC error; connect_code says which.
   *
   * @generated from enum value: REPORT_ERROR_CLASS_CONNECT_ERROR = 15;
   */
  CONNECT_ERROR = 15,

  /**
   * A browser DOMException (a storage quota, an aborted request).
   *
   * @generated from enum value: REPORT_ERROR_CLASS_DOM_EXCEPTION = 16;
   */
  DOM_EXCEPTION = 16,

  /**
   * Anything else, a thrown non-Error included.
   *
   * @generated from enum value: REPORT_ERROR_CLASS_OTHER = 17;
   */
  OTHER = 17,
}

/**
 * Describes the enum coordinator.v1.ReportErrorClass.
 */
export const ReportErrorClassSchema: GenEnum<ReportErrorClass> = /*@__PURE__*/
  enumDesc(file_coordinator_v1_report, 1);

/**
 * The Connect error code, by the same numbers (Connect protocol), plus NONE.
 *
 * @generated from enum coordinator.v1.ReportConnectCode
 */
export enum ReportConnectCode {
  /**
   * @generated from enum value: REPORT_CONNECT_CODE_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_CANCELED = 1;
   */
  CANCELED = 1,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_UNKNOWN = 2;
   */
  UNKNOWN = 2,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_INVALID_ARGUMENT = 3;
   */
  INVALID_ARGUMENT = 3,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_DEADLINE_EXCEEDED = 4;
   */
  DEADLINE_EXCEEDED = 4,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_NOT_FOUND = 5;
   */
  NOT_FOUND = 5,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_ALREADY_EXISTS = 6;
   */
  ALREADY_EXISTS = 6,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_PERMISSION_DENIED = 7;
   */
  PERMISSION_DENIED = 7,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_RESOURCE_EXHAUSTED = 8;
   */
  RESOURCE_EXHAUSTED = 8,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_FAILED_PRECONDITION = 9;
   */
  FAILED_PRECONDITION = 9,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_ABORTED = 10;
   */
  ABORTED = 10,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_OUT_OF_RANGE = 11;
   */
  OUT_OF_RANGE = 11,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_UNIMPLEMENTED = 12;
   */
  UNIMPLEMENTED = 12,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_INTERNAL = 13;
   */
  INTERNAL = 13,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_UNAVAILABLE = 14;
   */
  UNAVAILABLE = 14,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_DATA_LOSS = 15;
   */
  DATA_LOSS = 15,

  /**
   * @generated from enum value: REPORT_CONNECT_CODE_UNAUTHENTICATED = 16;
   */
  UNAUTHENTICATED = 16,

  /**
   * The failure is not an RPC error.
   *
   * @generated from enum value: REPORT_CONNECT_CODE_NONE = 17;
   */
  NONE = 17,
}

/**
 * Describes the enum coordinator.v1.ReportConnectCode.
 */
export const ReportConnectCodeSchema: GenEnum<ReportConnectCode> = /*@__PURE__*/
  enumDesc(file_coordinator_v1_report, 2);

/**
 * The app screen the failure happened on.
 *
 * @generated from enum coordinator.v1.ReportRoute
 */
export enum ReportRoute {
  /**
   * @generated from enum value: REPORT_ROUTE_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,

  /**
   * @generated from enum value: REPORT_ROUTE_COLLECTION = 1;
   */
  COLLECTION = 1,

  /**
   * @generated from enum value: REPORT_ROUTE_DISCOVER = 2;
   */
  DISCOVER = 2,

  /**
   * @generated from enum value: REPORT_ROUTE_STATS = 3;
   */
  STATS = 3,

  /**
   * @generated from enum value: REPORT_ROUTE_PROFILE = 4;
   */
  PROFILE = 4,

  /**
   * @generated from enum value: REPORT_ROUTE_SETTINGS = 5;
   */
  SETTINGS = 5,

  /**
   * @generated from enum value: REPORT_ROUTE_IMPORT = 6;
   */
  IMPORT = 6,

  /**
   * @generated from enum value: REPORT_ROUTE_REVIEW = 7;
   */
  REVIEW = 7,

  /**
   * @generated from enum value: REPORT_ROUTE_PRIVACY = 8;
   */
  PRIVACY = 8,

  /**
   * @generated from enum value: REPORT_ROUTE_CALLBACK = 9;
   */
  CALLBACK = 9,

  /**
   * @generated from enum value: REPORT_ROUTE_FIGURE = 10;
   */
  FIGURE = 10,

  /**
   * @generated from enum value: REPORT_ROUTE_OTHER = 11;
   */
  OTHER = 11,
}

/**
 * Describes the enum coordinator.v1.ReportRoute.
 */
export const ReportRouteSchema: GenEnum<ReportRoute> = /*@__PURE__*/
  enumDesc(file_coordinator_v1_report, 3);

/**
 * The kind of device, from the browser.
 *
 * @generated from enum coordinator.v1.ReportDevice
 */
export enum ReportDevice {
  /**
   * @generated from enum value: REPORT_DEVICE_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,

  /**
   * @generated from enum value: REPORT_DEVICE_IOS_SAFARI = 1;
   */
  IOS_SAFARI = 1,

  /**
   * @generated from enum value: REPORT_DEVICE_ANDROID_CHROME = 2;
   */
  ANDROID_CHROME = 2,

  /**
   * @generated from enum value: REPORT_DEVICE_DESKTOP = 3;
   */
  DESKTOP = 3,

  /**
   * @generated from enum value: REPORT_DEVICE_OTHER = 4;
   */
  OTHER = 4,
}

/**
 * Describes the enum coordinator.v1.ReportDevice.
 */
export const ReportDeviceSchema: GenEnum<ReportDevice> = /*@__PURE__*/
  enumDesc(file_coordinator_v1_report, 4);

/**
 * @generated from service coordinator.v1.ReportService
 */
export const ReportService: GenService<{
  /**
   * @generated from rpc coordinator.v1.ReportService.Submit
   */
  submit: {
    methodKind: "unary";
    input: typeof SubmitRequestSchema;
    output: typeof SubmitResponseSchema;
  },
}> = /*@__PURE__*/
  serviceDesc(file_coordinator_v1_report, 0);

