import type { EnvironmentFingerprint } from '../device.ts';
import type { StackInfo } from '../stack.ts';

export const TRACE_VERSION = 1;

/** A body as it went over the wire (de-chunked). Raw bytes are always recoverable. */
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
  /** Recorded request headers, every occurrence in order (from the raw header block). */
  requestHeaders: Record<string, string[]>;
  requestBody: TraceBody;
  /** 0 when no response status line arrived. */
  status: number;
  responseBody: TraceBody;
  startTime: string;
  durationMs: number;
  /** Set when the exchange did not complete normally (closed early, upstream error, proxy shutdown). */
  proxyError?: string;
}

/** A WebSocket upgrade the server accepted (101); the tunnel is not recorded in trace v1. */
export interface BidiOpened {
  type: 'bidi-opened';
  seq: number;
  path: string;
  status: number;
  requestHeaders: Record<string, string[]>;
  startTime: string;
}

export type TraceLine = TraceHeader | Exchange | BidiOpened;
