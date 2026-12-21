"use client";
/**
 * The money screens, as the Mac has them: Receive (the warning first, then the address, its QR code, copy, and test money)
 * and Cash out (test mode, nothing real moves). Add money opens Receive, as on the Mac. Pure: state in, markup out.
 */
import { useState, type ReactNode } from "react";
import type { FaucetState, HomeState, Panel } from "../../home/controller.ts";
import { t } from "../../lib/copy.ts";
import { Avatar } from "./parts.tsx";
import { qrMatrix, qrPath } from "../../wallet/qr.ts";
import { dollars } from "../../wallet/format.ts";
import type { HomeActions } from "./types.ts";

const QUIET_ZONE = 4;

/** The QR code of a text, drawn as one SVG path with a white border so any phone camera reads it. */
export function QrCode({ text, label }: { text: string; label: string }): ReactNode {
  const matrix = qrMatrix(text);
  const size = matrix.length + QUIET_ZONE * 2;
  return (
    <svg className="hy-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path transform={`translate(${QUIET_ZONE} ${QUIET_ZONE})`} d={qrPath(matrix)} fill="#000" />
    </svg>
  );
}

function TestMoney({ faucet, actions }: { faucet: FaucetState; actions: HomeActions }): ReactNode {
  switch (faucet.kind) {
    case "asking":
      return <p className="hy-note" role="status">{t("receive.outside.faucet.asking")}</p>;
    case "received":
      return <p className="hy-note" role="status">{t("receive.outside.faucet.received", { amount: dollars(faucet.amount) })}</p>;
    default:
      return (
        <>
          <button type="button" className="hy-pill" onClick={actions.getTestMoney}>{t("receive.outside.faucet")}</button>
          {faucet.kind === "unavailable" && <p className="hy-note" role="alert">{t("receive.outside.faucet.unavailable")}</p>}
        </>
      );
  }
}

function ReceivePanel({ state, actions }: { state: HomeState; actions: HomeActions }): ReactNode {
  const [copied, setCopied] = useState(false);
  const copy = (): void => { actions.copyAddress(); setCopied(true); };
  return (
    <>
      <p className="hy-warning" role="note">{t("receive.outside.warning")}</p>
      <p className="hy-section">{t("receive.outside.address")}</p>
      <p className="hy-address" translate="no">{state.me.address}</p>
      <QrCode text={state.me.address} label={t("receive.outside.qr")} />
      <button type="button" className="hy-pill" onClick={copy}>{copied ? t("common.copied") : t("receive.outside.copy")}</button>
      <TestMoney faucet={state.faucet} actions={actions} />
      <p className="hy-note">{t("receive.outside.note")}</p>
    </>
  );
}

function CashOutPanel(): ReactNode {
  return (
    <>
      <span className="hy-badge">{t("balance.header.testMode")}</span>
      <p className="hy-note">{t("settings.placeholder.cashOut")}</p>
    </>
  );
}

/** My picture (D-121): shown on my face, chosen from a file, removed again. Pure: the file work happens behind `actions`. */
function PicturePanel({ state, actions }: { state: HomeState; actions: HomeActions }): ReactNode {
  const has = state.me.address in state.pictures;
  const saving = state.picture.kind === "saving";
  return (
    <div className="hy-picture">
      <Avatar address={state.me.address} name={state.me.tag} size="xl" />
      <div className="hy-picture-actions">
        <label className="hy-pill hy-file" aria-disabled={saving}>
          {saving ? t("settings.picture.saving") : has ? t("settings.picture.change") : t("settings.picture.choose")}
          <input
            type="file" accept="image/*" disabled={saving}
            onChange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (file !== undefined) actions.choosePicture(file); }}
          />
        </label>
        {has && <button type="button" className="hy-pill" disabled={saving} onClick={actions.removePicture}>{t("settings.picture.remove")}</button>}
      </div>
      {state.picture.kind === "failed" && <p className="hy-note" role="alert">{t(state.picture.key)}</p>}
      <p className="hy-note">{t("settings.picture.caption.web")}</p>
    </div>
  );
}

const TITLES: Record<Panel, string> = { receive: "receive.outside.title", cashOut: "balance.actions.cashOut", picture: "settings.picture.title" };

export function MoneyPanel({ panel, state, actions }: { panel: Panel; state: HomeState; actions: HomeActions }): ReactNode {
  return (
    <div className="hy-scrim">
      <div className="hy-sheet" role="dialog" aria-modal="true" aria-label={t(TITLES[panel])}>
        <header className="hy-sheet-head">
          <button type="button" className="hy-link" onClick={actions.closePanel}>{t("common.close")}</button>
          <h2>{t(TITLES[panel])}</h2>
          <span aria-hidden="true" />
        </header>
        <div className="hy-money">{panel === "receive" ? <ReceivePanel state={state} actions={actions} /> : panel === "picture" ? <PicturePanel state={state} actions={actions} /> : <CashOutPanel />}</div>
      </div>
    </div>
  );
}
