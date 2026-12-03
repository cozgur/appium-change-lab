import type { EnvironmentFingerprint } from '../device.ts';
import type { StackInfo } from '../stack.ts';

export const TRACE_VERSION = 1;

/** A body as it went over the wire. Raw bytes are always recoverable. */
export interface TraceBody {
  encoding: 'utf8' | 'base64';
  text: string;
}

/** First line of every trace file. */
export interface TraceHeader {
  type: 'header';
  traceVersion: number;
  scenario: string;
  stack: StackInfo;
  environment: EnvironmentFingerprint;
  /** host:port of the proxy the client used and of the Appium server behind it. */
  endpoints: { proxy: string; server: string };
}

/** One HTTP request/response pair between client and server. */
export interface Exchange {
  type: 'exchange';
  seq: number;
  method: string;
  path: string;
  requestHeaders: Record<string, string>;
  requestBody: TraceBody;
  status: number;
  responseBody: TraceBody;
  startTime: string;
  durationMs: number;
  proxyError?: string;
}

/** A WebSocket upgrade was tunnelled; BiDi frames are not recorded in trace v1. */
export interface BidiOpened {
  type: 'bidi-opened';
  seq: number;
  path: string;
  startTime: string;
}

export type TraceLine = TraceHeader | Exchange | BidiOpened;
