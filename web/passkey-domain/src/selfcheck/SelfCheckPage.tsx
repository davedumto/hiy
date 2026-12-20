"use client";
import { useEffect, useState } from "react";
import addressVectors from "../../../../docs/vectors/address-derivation.json";
import digestVectors from "../../../../docs/vectors/auth-digest.json";
import { runSelfCheck, type SelfCheckReport } from "./selfcheck.ts";
import { USDC_ID } from "../wallet/config.ts";

/** A page for the founder's Chrome (chrome-test.md C.9): runs the vectors in the page and shows N/N. Not linked from anywhere. */
export default function SelfCheck() {
  const [report, setReport] = useState<SelfCheckReport | null>(null);
  useEffect(() => {
    void runSelfCheck({ address: addressVectors, digest: digestVectors as never, usdc: USDC_ID, subtle: crypto.subtle }).then(setReport);
  }, []);
  return (
    <main id="main" className="app-card">
      <h1>Hiy self-check</h1>
      {report === null ? <p role="status">Running...</p> : (
        <>
          <p id="result" role="status">Self-check: {report.passed}/{report.total}</p>
          <ul>{report.checks.filter((c) => !c.ok).map((c) => <li key={c.name}>FAILED {c.name} {c.detail ?? ""}</li>)}</ul>
        </>
      )}
    </main>
  );
}
