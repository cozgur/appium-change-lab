export interface Assertion {
  name: string;
  pass: boolean;
  detail?: string;
}

export interface Scenario {
  name: string;
  description: string;
  /** Packages force-stopped before every run (outside the trace), so each run starts the same. */
  resetPackages: readonly string[];
  /** W3C capabilities, sent unchanged to every stack. */
  capabilities: WebdriverIO.Capabilities;
  /** Runs the steps and returns predefined assertions; the verdict uses only these. */
  run(browser: WebdriverIO.Browser): Promise<Assertion[]>;
}
