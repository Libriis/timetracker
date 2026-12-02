import { useState, useRef } from 'react';
import { Check, Copy, Download, Info, ReceiptText } from 'lucide-react';
import { buildInvoiceLines, round2 } from '../../lib/billing.js';
import { formatEUR, isoDay } from '../../lib/format.js';
import { Button } from '../../components/ui/Button.jsx';
import { Checkbox } from '../../components/ui/Checkbox.jsx';
import { Modal } from '../../components/ui/Modal.jsx';
import { readUiPref, writeUiPref } from '../../lib/useMediaQuery.js';
import { clientMoney } from './logModel.js';

// UI-only preference (never in backups): show the Hours column. Off hides it on screen,
// in "Copy for Excel" and in the CSV, for invoices where the client should not see hours.
const SHOW_HOURS_KEY = 'tracker:ui:invoiceLinesShowHours';
// Show the Rate column, on screen, in the copy and in the CSV.
const SHOW_RATE_KEY = 'tracker:ui:invoiceLinesShowRate';
// Show the entries' notes (what was done) under each line, also in the copy and the CSV.
const SHOW_NOTES_KEY = 'tracker:ui:invoiceLinesShowNotes';
// Net only: hide VAT %, VAT and Gross, on screen, in the copy and in the CSV.
const NET_ONLY_KEY = 'tracker:ui:invoiceLinesNetOnly';

export function InvoiceLinesModal({ entries, rates, clientRates, vat, clientVat, rounding, clientRounding, csvFormat, onClose }) {
  const [includeFree, setIncludeFree] = useState(false);
  const [showHours, setShowHoursState] = useState(() => readUiPref(SHOW_HOURS_KEY, true) !== false);
  const setShowHours = (v) => { setShowHoursState(v); writeUiPref(SHOW_HOURS_KEY, v); };
  const [showRate, setShowRateState] = useState(() => readUiPref(SHOW_RATE_KEY, true) !== false);
  const setShowRate = (v) => { setShowRateState(v); writeUiPref(SHOW_RATE_KEY, v); };
  const [showNotes, setShowNotesState] = useState(() => readUiPref(SHOW_NOTES_KEY, false) === true);
  const setShowNotes = (v) => { setShowNotesState(v); writeUiPref(SHOW_NOTES_KEY, v); };
  const [netOnly, setNetOnlyState] = useState(() => readUiPref(NET_ONLY_KEY, false) === true);
  const setNetOnly = (v) => { setNetOnlyState(v); writeUiPref(NET_ONLY_KEY, v); };
  const [copied, setCopied] = useState(false);
  const taRef = useRef(null);
  const excel = csvFormat === 'excel-sk';
  const dec = (n, dp = 2) => { const s = Number(n).toFixed(dp); return excel ? s.replace('.', ',') : s; };
  const { lines, totalNet, totalVat, totalGross, totalHours } = buildInvoiceLines(entries, { rates, clientRates, vat, clientVat, rounding, clientRounding, includeFree });
  // The Log (and the PDF invoice) add exact amounts per client and round once; these lines round
  // per line, so qty × rate is exact. When that moves a cent, say by how much, in plain words.
  const cfg = { rates, clientRates, vat, clientVat, rounding, clientRounding };
  const log = clientMoney(entries, cfg);
  const diffGross = round2(totalGross - log.gross);
  const diffNet = round2(totalNet - log.net);
  const off = (d) => Math.abs(d) >= 0.005;
  const centsOff = lines.length > 0 && (off(diffNet) || (!netOnly && off(diffGross)));
  const word = (d) => `${formatEUR(Math.abs(d))} ${d > 0 ? 'more' : 'less'}`;

  // Hours to as many decimals as it takes for hours × rate to give the line's net to the cent
  // (2 for quarter hours, up to 6 for odd minutes), on screen, in the clipboard and in the CSV.
  const hoursDp = (l) => {
    if (l.free || !l.rate) return 2;
    for (let dp = 2; dp <= 6; dp++) {
      if (Math.abs(round2(Number(l.hours.toFixed(dp)) * l.rate) - l.net) < 0.001) return dp;
    }
    return 6;
  };
  const qty = (l) => dec(l.hours, hoursDp(l));

  const header = ['Description', ...(showHours ? ['Hours'] : []), ...(showRate ? ['Rate (EUR/h)'] : []), 'Net (EUR)', ...(netOnly ? [] : ['VAT %', 'Gross (EUR)'])];
  const blanks = header.length - 1;
  // With notes on, each note is its own row under its line, text in the Description column only.
  const rows = lines.flatMap(l => [
    [l.desc, ...(showHours ? [qty(l)] : []), ...(showRate ? [dec(l.rate)] : []), dec(l.net), ...(netOnly ? [] : [String(l.vatPct), dec(l.gross)])],
    ...(showNotes ? l.notes.map(n => [`  - ${n.replace(/[\t\r\n]+/g, ' ')}`, ...Array(blanks).fill('')]) : []),
  ]);
  const tsv = [header, ...rows].map(r => r.join('\t')).join('\n');

  const copy = async () => {
    try { await navigator.clipboard.writeText(tsv); setCopied(true); setTimeout(() => setCopied(false), 2000); return; } catch (e) { /* fall back */ }
    if (taRef.current) { taRef.current.focus(); taRef.current.select(); try { document.execCommand('copy'); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch (e) { /* manual */ } }
  };
  const exportCSV = () => {
    const sep = excel ? ';' : ',';
    const body = [header, ...rows].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(sep)).join('\r\n');
    const csv = (excel ? 'sep=;\r\n' : '') + body;
    const blob = new Blob([excel ? '﻿' + csv : csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `invoice-lines-${isoDay()}.csv`; a.click();
    // Let the download start before the blob goes away (WebView2 can read it a tick later).
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const th = 'whitespace-nowrap px-3 py-2.5 text-2xs font-semibold uppercase tracking-[0.08em] text-fg-subtle';
  return (
    <Modal title="Invoice lines" size="xl" icon={<ReceiptText />}
      description="Grouped by project and activity from the current Log filter. Hours are billable hours after rounding, with enough decimals that hours × rate gives the net to the cent."
      onClose={onClose}
      footer={(
        <>
          <div className="mr-auto flex flex-wrap items-center gap-x-5 gap-y-2">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-muted">
              <Checkbox checked={showHours} onCheckedChange={(v) => setShowHours(!!v)} />
              Show hours
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-muted">
              <Checkbox checked={showRate} onCheckedChange={(v) => setShowRate(!!v)} />
              Show rate
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-muted">
              <Checkbox checked={includeFree} onCheckedChange={(v) => setIncludeFree(!!v)} />
              Include complimentary work as €0 lines
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-muted">
              <Checkbox checked={showNotes} onCheckedChange={(v) => setShowNotes(!!v)} />
              Show notes
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-muted">
              <Checkbox checked={netOnly} onCheckedChange={(v) => setNetOnly(!!v)} />
              Net only
            </label>
          </div>
          <Button variant="secondary" onClick={(ev) => { if (ev.detail <= 1) exportCSV(); }} disabled={lines.length === 0}><Download /> Export CSV</Button>
          <Button variant="primary" onClick={copy} disabled={lines.length === 0}>
            {copied ? <><Check /> Copied</> : <><Copy /> Copy for Excel</>}
          </Button>
        </>
      )}>
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full text-sm">
          <thead className="border-b border-line bg-surface-2/70">
            <tr className="text-left">
              <th className={th}>Description</th>
              {showHours && <th className={`${th} text-right`}>Hours</th>}
              {showRate && <th className={`${th} text-right`}>Rate</th>}
              <th className={`${th} text-right`}>Net</th>
              {!netOnly && <>
                <th className={`${th} text-right`}>VAT %</th>
                <th className={`${th} text-right`}>VAT</th>
                <th className={`${th} text-right`}>Gross</th>
              </>}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {lines.map((l, i) => (
              <tr key={i} className="hover:bg-surface-2/50">
                <td className="px-3 py-2.5 text-fg">
                  {l.desc}
                  {showNotes && l.notes.length > 0 && (
                    <ul className="mt-1.5 space-y-0.5 text-xs leading-[18px] text-fg-subtle">
                      {l.notes.map((n, j) => <li key={j} className="flex gap-1.5"><span aria-hidden>–</span><span>{n}</span></li>)}
                    </ul>
                  )}
                </td>
                {showHours && <td className="whitespace-nowrap px-3 py-2.5 text-right align-top text-fg tnum">{qty(l)} h</td>}
                {showRate && <td className="whitespace-nowrap px-3 py-2.5 text-right align-top text-fg-subtle tnum">{l.free ? '—' : formatEUR(l.rate)}</td>}
                <td className="whitespace-nowrap px-3 py-2.5 text-right align-top text-fg tnum">{formatEUR(l.net)}</td>
                {!netOnly && <>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right align-top text-fg-subtle tnum">{l.vatPct}%</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right align-top text-fg-muted tnum">{formatEUR(l.vatAmt)}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right align-top font-medium text-fg tnum">{formatEUR(l.gross)}</td>
                </>}
              </tr>
            ))}
            {lines.length === 0 && (
              <tr><td colSpan={2 + (showHours ? 1 : 0) + (showRate ? 1 : 0) + (netOnly ? 0 : 3)} className="px-3 py-8 text-center text-fg-subtle">No billable lines for this filter.</td></tr>
            )}
          </tbody>
          {lines.length > 0 && (
            <tfoot className="border-t border-line-strong bg-surface-2/70 font-semibold">
              <tr>
                <td className="px-3 py-3 text-fg">Total</td>
                {showHours && <td className="whitespace-nowrap px-3 py-3 text-right text-fg tnum">{dec(totalHours)} h</td>}
                {showRate && <td></td>}
                <td className="whitespace-nowrap px-3 py-3 text-right text-fg tnum">{formatEUR(totalNet)}</td>
                {!netOnly && <>
                  <td></td>
                  <td className="whitespace-nowrap px-3 py-3 text-right text-fg-muted tnum">{formatEUR(totalVat)}</td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-semibold text-fg tnum">{formatEUR(totalGross)}</td>
                </>}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {centsOff && (
        <p className="mt-3 flex items-start gap-1.5 text-xs leading-[18px] text-fg-subtle">
          <Info className="mt-px size-3.5 shrink-0" aria-hidden />
          <span className="tnum">
            Lines are rounded per line:{' '}
            {off(diffNet) && <>net <span className="font-medium text-fg-muted">{word(diffNet)}</span></>}
            {off(diffNet) && !netOnly && off(diffGross) && ', '}
            {!netOnly && off(diffGross) && <>incl. VAT <span className="font-medium text-fg-muted">{word(diffGross)}</span></>}
            {' '}than the Log total ({formatEUR(log.net)} net{netOnly ? '' : `, ${formatEUR(log.gross)} incl. VAT`}).
          </span>
        </p>
      )}

      <textarea ref={taRef} readOnly value={tsv} aria-hidden="true" tabIndex={-1}
        className="pointer-events-none absolute h-px w-px opacity-0" />
    </Modal>
  );
}
