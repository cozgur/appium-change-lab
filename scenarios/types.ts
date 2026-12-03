export interface Assertion {
  name: string;
  pass: boolean;
  detail?: string;
}

interface ScenarioBase {
  name: string;
  description: string;
  /** Packages force-stopped before every run (outside the trace), so each run starts the same. */
  resetPackages: readonly string[];
}

/** A scenario driven through a WebdriverIO session. */
export interface SessionScenario extends ScenarioBase {
  kind: 'session';
  /** W3C capabilities, sent unchanged to every stack. */
  capabilities: WebdriverIO.Capabilities;
  /** Runs the steps and returns predefined assertions; the verdict uses only these. */
  run(browser: WebdriverIO.Browser): Promise<Assertion[]>;
}

/** Sends raw WebDriver requests, for requests no client would produce (e.g. malformed sessions). */
export interface RawScenario extends ScenarioBase {
  kind: 'raw';
  run(client: RawClient): Promise<Assertion[]>;
}

export type Scenario = SessionScenario | RawScenario;

export interface RawResponse {
  status: number;
  text: string;
  /** Parsed body, or undefined when the body is not JSON. */
  json: unknown;
}

/** Minimal HTTP client bound to the target (the recording proxy, or the server in direct mode). */
export interface RawClient {
  /** Device serial, for scenarios that need to name the device in capabilities. */
  udid: string;
  request(method: string, path: string, body?: string, headers?: Record<string, string>): Promise<RawResponse>;
}
